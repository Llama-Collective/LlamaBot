import { prepareReviewEdit } from "../review/ReviewChange.js";
import { checkedInteraction } from "../interaction/CheckedInteraction.js";
import { card } from "../ui/Design.js";
import { beginTool, type ToolInteraction } from "../interaction/ToolInput.js";
import { withJob, JobStopped } from "../staff/Jobs.js";
/** Private timeline selection. Publishing and live changes never share a confirmation. */
import { randomBytes } from "node:crypto";
import {
    ActionRowBuilder, ButtonBuilder, ButtonStyle, escapeMarkdown, MessageFlags, StringSelectMenuBuilder,
    type MessageComponentInteraction,
} from "discord.js";
import type { GuildHolder } from "../GuildHolder.js";
import type { Submission } from "../submissions/Submission.js";
import { SubmissionConfigs } from "../submissions/SubmissionConfigs.js";
import { SubmissionStatus } from "../submissions/SubmissionStatus.js";
import { isAdmin, isEditor } from "../permissions/Permissions.js";
import { isTestingStatus } from "../submissions/SubmissionRules.js";
import { testingEnabled } from "./TestingCredits.js";
import { CREA_TRANSPORT, reviewSession, setTimelines, draftPrune, trackedTransport, listedTimelines, requestExport, timelineOption, type CreaPublishChoice, type CreaTransport, type PruneDraft, type PublishRole } from "./CreaPublish.js";
import { copyCreaSessionLater, publishesToCrea } from "./CreaPublishing.js";

/** How long the list waits for the editor. */
const REVIEW_MS = 10 * 60_000;

function publishRole(interaction: ToolInteraction, guildHolder: GuildHolder): PublishRole | null {
    if (isAdmin(interaction)) return "admin";
    if (isEditor(interaction, guildHolder)) return "editor";
    return null;
}

export async function reviewCreaPublish(guildHolder: GuildHolder, interaction: ToolInteraction, submission: Submission, transport: CreaTransport = CREA_TRANSPORT,
    verify?: () => Promise<unknown>, request?: {mode: "publish" | "fold" | "unfold"; timeline?: number}): Promise<void> {
    const key = guildHolder.getBot().getCreaGrantKey();
    const live = request?.mode === "fold" || request?.mode === "unfold";
    const enabled = () => testingEnabled(guildHolder) && (live || publishesToCrea(guildHolder));
    if (!enabled() || !key) {
        if (interaction.deferred) await interaction.editReply("Publishing Crea sessions is turned off.");
        else await interaction.reply({ content: "Publishing Crea sessions is not turned on for this archive.", flags: MessageFlags.Ephemeral });
        return;
    }
    const role = publishRole(interaction, guildHolder);
    if (role === null) {
        if (interaction.deferred) await interaction.editReply("Only editors and admins can choose what to publish.");
        else await interaction.reply({ content: "Only editors and admins choose what of a Crea session is published.", flags: MessageFlags.Ephemeral });
        return;
    }
    const name = (interaction.inCachedGuild() ? interaction.member.displayName : null) || interaction.user.displayName || interaction.user.username;
    const person = { by: interaction.user.id, name: name.slice(0, 64), role };
    const source = { archive: guildHolder.getGuild().id, submission: submission.getId(), key };
    await beginTool(interaction);

    const config = submission.getConfigManager();
    const finish = async (content: string) => interaction.editReply({content, components: [], embeds: [], allowedMentions: {parse: []}});
    if (!isTestingStatus(config.getConfig(SubmissionConfigs.STATUS))) {
        await finish("This submission is closed to testing.");
        return;
    }
    const unfolding = request?.mode === "unfold";
    await finish(request ? "Loading the saved timelines…" : "Asking Crea which timelines to leave out…");
    let draft: PruneDraft;
    try {
        const answer = await withJob(guildHolder, {kind: "Crea timeline review", owner: person.by, channel: source.submission}, async job => {
            job.progress(request ? "Loading timelines" : "Waiting for timeline suggestions");
            const tracked = trackedTransport(transport, job);
            if (request) return {state: "ready" as const, draft: await reviewSession(tracked, source, person)};
            return draftPrune(tracked, source, person);
        });
        if (answer.state === "drafting") { await finish("Crea is still drafting its suggestion. Try again in a minute."); return; }
        if (answer.state === "failed") { await finish("Crea couldn’t suggest timelines. Ask LlamaBot to prune the session file to choose them manually."); return; }
        draft = answer.draft;
        await verify?.();
    } catch (error) {
        await finish(error instanceof JobStopped ? "Cancelled the review. No timelines were confirmed."
            : "I couldn’t load the saved session. Check that a test has synced and try again.");
        return;
    }
    const target = {...source, expected: draft.version};
    const folded = new Set(draft.folded);
    const rows = draft.timelines.filter(row => folded.has(row.branch) === unfolding);
    if (!rows.length) {
        await finish(unfolding ? "There are no folded timelines to restore." : "No active timelines are available. Restore a folded timeline first.");
        return;
    }
    if (request?.timeline !== undefined && !rows.some(row => row.branch === request.timeline)) {
        await finish(`Timeline ${request.timeline} is unavailable for this action. Nothing was changed.`);
        return;
    }
    const previous = config.getConfig(SubmissionConfigs.CREA_PUBLISH);
    const initial = new Set(live ? [] : request ? previous?.leaveOut : draft.leaveOut.map(row => row.branch));
    if (request?.timeline !== undefined) initial.add(request.timeline);
    const selection = new Set(rows.filter(row => initial.has(row.branch)).map(row => row.branch));
    const view = {...draft, timelines: rows};
    const pages = Math.ceil(rows.length / 25);
    let page = 0, confirming = false, settled = false, busy = false;
    let prefix = "";
    const title = unfolding ? "Restore live timelines" : live ? "Clean up the live session" : "Choose timelines for the published copy";
    const action = unfolding ? "Restore" : live ? "Fold" : "Leave out";
    const selectedIds = () => [...selection].sort((a, b) => a - b);
    const render = () => {
        // Every selection gets fresh component IDs. A late click cannot
        // confirm a different set of branches than the one on screen.
        prefix = `creaPublish~${randomBytes(6).toString("hex")}~`;
        const control = (key: string, label: string, style = ButtonStyle.Secondary) =>
            new ButtonBuilder().setCustomId(prefix + key).setLabel(label).setStyle(style);
        const {shown} = listedTimelines(view, page);
        const picked = selectedIds();
        const blocked = !unfolding && selection.size === rows.length;
        const parts = [
            !confirming && draft.summary && escapeMarkdown(draft.summary).slice(0, 1400),
            unfolding ? "Return the selected timelines to everyone’s shared session. Existing archive files stay unchanged."
                : live ? "Folding hides timelines from everyone in the live session. You can restore them later. Future exports normally omit them. Existing archive files stay unchanged."
                : "Select timelines to leave out of the archive copy. The live session stays unchanged. Crea keeps any parent needed by another timeline.",
            !live && folded.size && `${folded.size} already folded. Folded timelines are omitted unless needed by another timeline.`,
            `**${action} · ${picked.length}**  ${picked.slice(0, 40).map(n => "#" + n).join(", ")}${picked.length > 40 ? " …" : ""}`,
            blocked && "Keep at least one active timeline.",
            confirming && `Confirm this change for everyone in the live session. You can ask LlamaBot to ${unfolding ? "fold" : "restore"} these timelines later.`,
            !confirming && pages > 1 && `Page ${page + 1} of ${pages} · Selections carry across pages.`,
        ].filter(Boolean);
        const components: (ActionRowBuilder<ButtonBuilder> | ActionRowBuilder<StringSelectMenuBuilder>)[] = [];
        const controls = new ActionRowBuilder<ButtonBuilder>();
        if (confirming) {
            controls.addComponents(control("apply", unfolding ? "Confirm live restore" : "Confirm live cleanup", ButtonStyle.Primary),
                control("back", "Back"));
        } else {
            const menu = new StringSelectMenuBuilder().setCustomId(prefix + "leave").setPlaceholder(action + " timelines")
                .setMinValues(0).setMaxValues(shown.length).addOptions(shown.map(row => {
                    const option = timelineOption(view, row.branch);
                    return {...option, label: (`#${row.branch} · ` + option.label).slice(0, 100),
                        value: String(row.branch), default: selection.has(row.branch)};
                }));
            components.push(new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(menu));
            if (pages > 1) controls.addComponents(control("prev", "Previous").setDisabled(!page), control("next", "Next").setDisabled(page + 1 >= pages));
            controls.addComponents(control("confirm", live ? "Review live changes" : selection.size ? "Confirm exclusions" : "Include all active",
                ButtonStyle.Primary).setDisabled(blocked || (live && !picked.length)));
            if (!live && picked.length) controls.addComponents(control("clear", "Clear exclusions"));
        }
        controls.addComponents(control("cancel", "Cancel"));
        components.push(controls);
        return {content: "", embeds: [card(title, confirming ? "warning" : "waiting", parts.join("\n\n"))], components, allowedMentions: {parse: [] as never[]}};
    };
    const reply = await interaction.editReply(render());
    const collector = reply.createMessageComponentCollector({time: REVIEW_MS, filter: (i: MessageComponentInteraction) =>
        i.user.id === person.by && i.customId.startsWith("creaPublish~")});
    const stop = () => { settled = true; collector.stop("chosen"); };
    collector.on("collect", async (received: MessageComponentInteraction) => {
        const component = checkedInteraction(received);
        if (settled || component.user.id !== person.by) return;
        if (busy || !component.customId.startsWith(prefix)) {
            await component.deferUpdate().catch(() => {});
            return;
        }
        busy = true;
        try {
            const key = component.customId.slice(prefix.length);
            await component.deferUpdate();
            if (key === "cancel") { stop(); await finish("Cancelled. No timelines were changed."); return; }
            if (!component.isButton() && !component.isStringSelectMenu()) return;
            const role: PublishRole | null = isAdmin(component) ? "admin" : isEditor(component, guildHolder) ? "editor" : null;
            if (!role || !enabled() || component.guildId !== guildHolder.getGuildId() || !isTestingStatus(config.getConfig(SubmissionConfigs.STATUS))) {
                stop(); await finish("Access or settings changed. No timelines were confirmed."); return;
            }
            if (!confirming && key === "leave" && component.isStringSelectMenu()) {
                const {shown} = listedTimelines(view, page);
                const allowed = new Set(shown.map(row => String(row.branch)));
                if (component.values.some(value => !allowed.has(value))) return;
                for (const row of shown) selection.delete(row.branch);
                for (const value of component.values) selection.add(Number(value));
            } else if (!component.isButton()) return;
            else if (key === "back") confirming = false;
            else if (key === "prev" && !confirming && page) page--;
            else if (key === "next" && !confirming && page + 1 < pages) page++;
            else if (key === "clear" && !live && !confirming) selection.clear();
            else if (key === "confirm" && live && !confirming && selection.size && (unfolding || selection.size < rows.length)) confirming = true;
            else if ((live && confirming && key === "apply" && selection.size) || (!live && key === "confirm" && selection.size < rows.length)) {
                stop();
                const ids = selectedIds();
                const actor: typeof person = {...person, role};
                await finish(live ? "Updating the shared session…" : "Checking the timeline selection with Crea…");
                const commit = async () => {
                    try { await verify?.(); }
                    catch { return "The submission, request or access changed. No timelines were confirmed. Start a new review."; }
                    if (!enabled() || !isTestingStatus(config.getConfig(SubmissionConfigs.STATUS)) ||
                        JSON.stringify(config.getConfig(SubmissionConfigs.CREA_PUBLISH)) !== JSON.stringify(previous))
                        return "The session settings changed. No timelines were confirmed.";
                    if (live) {
                        await setTimelines(transport, target, actor, ids, !unfolding);
                        return `${unfolding ? "Restored" : "Folded"} ${ids.length} live timeline${ids.length === 1 ? "" : "s"}. The existing archive copy is unchanged.`;
                    }
                    const choice: CreaPublishChoice = {...actor, leaveOut: ids, at: Date.now()};
                    const job = await requestExport(transport, target, choice);
                    if (job.state === "failed") return "Crea refused the copy. The previous publication choice is unchanged.";
                    const save = prepareReviewEdit(submission, actor.by, "Timelines");
                    config.setConfig(SubmissionConfigs.CREA_PUBLISH, choice);
                    try { await save(); }
                    catch (error) { config.setConfig(SubmissionConfigs.CREA_PUBLISH, previous); throw error; }
                    const accepted = config.getConfig(SubmissionConfigs.STATUS) === SubmissionStatus.ACCEPTED;
                    if (accepted) copyCreaSessionLater(guildHolder, submission, transport, draft.version);
                    return `Saved the archive selection. ${accepted ? "Crea is preparing the published copy." : "The copy will be included when the submission is published."} The live session is unchanged.`;
                };
                await finish(await submission.run(commit));
                return;
            } else return;
            await interaction.editReply(render());
        } catch (error) {
            stop();
            const changed = error instanceof Error && /answered 409/.test(error.message);
            await finish(changed ? "The session changed. No timelines were confirmed. Review it again."
                : "I couldn’t verify this operation. Check the Crea session before trying again.").catch(() => {});
        } finally { busy = false; }
    });
    collector.on("end", (_collected, reason) => {
        if (reason !== "chosen") {
            settled = true;
            void finish("This review expired. No timelines were confirmed.").catch(() => {});
        }
    });
}
