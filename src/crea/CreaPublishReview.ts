import { prepareReviewEdit } from "../review/ReviewChange.js";
import { checkedInteraction } from "../interaction/CheckedInteraction.js";
import { card } from "../ui/Design.js";
import { beginTool, type ToolInteraction } from "../interaction/ToolInput.js";
import { withJob, JobStopped } from "../staff/Jobs.js";
/**
 * `/crea publish` (M5.2): an editor reviews what of a submission's Crea session the archive publishes. Crea drafts
 * which timelines to leave out; the editor sees them as a pre-checked list, adjusts it and confirms, or publishes
 * everything. The choice is kept on the submission and sent to Crea, which starts the copy and records the
 * confirmation publicly. Everything here is ephemeral: nothing is posted in the thread (decision 31).
 */
import { randomBytes } from "node:crypto";
import {
    ActionRowBuilder, ButtonBuilder, ButtonStyle, ComponentType, MessageFlags, StringSelectMenuBuilder,
    type MessageComponentInteraction,
} from "discord.js";
import type { GuildHolder } from "../GuildHolder.js";
import type { Submission } from "../submissions/Submission.js";
import { SubmissionConfigs } from "../submissions/SubmissionConfigs.js";
import { SubmissionStatus } from "../submissions/SubmissionStatus.js";
import { isAdmin, isEditor } from "../permissions/Permissions.js";
import { CREA_TRANSPORT, draftPrune, trackedTransport, listedTimelines, requestExport, timelineOption, type CreaPublishChoice, type CreaTransport, type PruneDraft, type PublishRole } from "./CreaPublish.js";
import { copyCreaSessionLater, publishesToCrea } from "./CreaPublishing.js";

/** How long the list waits for the editor. */
const REVIEW_MS = 10 * 60_000;

function publishRole(interaction: ToolInteraction, guildHolder: GuildHolder): PublishRole | null {
    if (isAdmin(interaction)) return "admin";
    if (isEditor(interaction, guildHolder)) return "editor";
    return null;
}

export async function reviewCreaPublish(guildHolder: GuildHolder, interaction: ToolInteraction, submission: Submission, transport: CreaTransport = CREA_TRANSPORT,
    verify?: () => Promise<unknown>): Promise<void> {
    const key = guildHolder.getBot().getCreaGrantKey();
    if (!publishesToCrea(guildHolder) || key === null) {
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
    const target = { archive: guildHolder.getGuild().id, submission: submission.getId(), key };
    await beginTool(interaction);

    let draft: PruneDraft;
    try {
        const answer = await withJob(guildHolder, { kind: "Crea publication review", owner: person.by, channel: submission.getId() }, async job => {
            job.progress("Waiting for timeline suggestions");
            return draftPrune(trackedTransport(transport, job), target, person);
        });
        if (answer.state === "drafting") { await interaction.editReply("Crea is still drafting its suggestion. Run this again in a minute."); return; }
        if (answer.state === "failed") { await interaction.editReply(`Crea could not draft a suggestion: ${answer.message}`); return; }
        draft = answer.draft;
    } catch (error) {
        if (error instanceof JobStopped) { await interaction.editReply("Cancelled the review. No timelines were confirmed."); return; }
        await interaction.editReply(`Crea did not answer: ${(error as Error)?.message ?? error}. Try again in a moment.`);
        return;
    }

    await verify?.();
    const { shown, hidden } = listedTimelines(draft);
    const nonce = randomBytes(6).toString("hex");
    const ids = { select: `creaPublish~${nonce}~leave`, confirm: `creaPublish~${nonce}~confirm`, all: `creaPublish~${nonce}~all` };
    const suggested = new Set(draft.leaveOut.map(row => row.branch));
    let leaveOut = shown.filter(t => suggested.has(t.branch)).map(t => t.branch);
    const menu = shown.length ? new StringSelectMenuBuilder().setCustomId(ids.select).setPlaceholder("Timelines to leave out")
        .setMinValues(0).setMaxValues(shown.length)
        .addOptions(shown.map(t => ({ value: String(t.branch), ...timelineOption(draft, t.branch), default: suggested.has(t.branch) }))) : null;
    const buttons = new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder().setCustomId(ids.confirm).setLabel("Confirm exclusions").setStyle(ButtonStyle.Primary),
        new ButtonBuilder().setCustomId(ids.all).setLabel("Include all timelines").setStyle(ButtonStyle.Secondary));
    const lines = [
        draft.summary.trim(),
        "**Checked timelines are excluded.** The original session keeps every timeline.",
        hidden > 0 ? `${hidden} more timeline${hidden === 1 ? " is" : "s are"} kept and not listed.` : "",
    ].filter(Boolean);
    const reply = await interaction.editReply({
        embeds: [card("Which timelines should be left out?", "waiting", lines.join("\n\n"))],
        components: menu ? [new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(menu), buttons] : [buttons],
        allowedMentions: { parse: [] },
    });

    const collector = reply.createMessageComponentCollector({ time: REVIEW_MS, filter: (i: MessageComponentInteraction) => i.user.id === interaction.user.id && i.customId.startsWith(`creaPublish~${nonce}~`) });
    let settled = false;
    collector.on("collect", async (received: MessageComponentInteraction) => {
        const component = checkedInteraction(received);
        if (settled) return;
        if (component.componentType === ComponentType.StringSelect && component.isStringSelectMenu()) {
            leaveOut = component.values.map(Number);
            await component.deferUpdate();
            return;
        }
        settled = true;
        if (!component.isButton() || (component.customId !== ids.all && component.customId !== ids.confirm) ||
            !publishesToCrea(guildHolder) || (!isAdmin(component) && !isEditor(component, guildHolder)) ||
            component.guildId !== guildHolder.getGuildId()) {
            collector.stop("chosen");
            await component.update({ content: "Access or settings changed. No timelines were confirmed.", components: [], embeds: [] });
            return;
        }
        collector.stop("chosen");
        await component.deferUpdate();
        try { await verify?.(); }
        catch {
            await interaction.editReply({ content: "The submission, request or access changed. No timelines were confirmed. Start a new review.", components: [], embeds: [] });
            return;
        }
        const choice: CreaPublishChoice = { ...person, role: isAdmin(component) ? "admin" : "editor",
            leaveOut: component.customId === ids.all ? [] : leaveOut, at: Date.now() };
        const save = prepareReviewEdit(submission, component.user.id, "Timelines");
        submission.getConfigManager().setConfig(SubmissionConfigs.CREA_PUBLISH, choice);
        await save();
        await interaction.editReply({ content: "Confirmed. Crea is making the copy…", components: [], embeds: [] });
        let outcome: string;
        try {
            const job = await requestExport(transport, target, choice);
            outcome = job.state === "failed" ? `Crea refused the copy: ${job.message ?? ""}` : "Crea is making the copy";
        } catch (error) {
            outcome = `Crea did not answer (${(error as Error)?.message ?? error}); the copy is asked for again when the entry is published`;
        }
        const left = choice.leaveOut.length === 0 ? "every timeline is published" : `leaving out timeline${choice.leaveOut.length === 1 ? "" : "s"} ${choice.leaveOut.join(", ")}`;
        const accepted = submission.getConfigManager().getConfig(SubmissionConfigs.STATUS) === SubmissionStatus.ACCEPTED;
        // An entry already published gets its copy now; otherwise it follows the publish.
        if (accepted) copyCreaSessionLater(guildHolder, submission, transport);
        await interaction.editReply({ content: `Confirmed: ${left}. ${outcome}; ${accepted ? "it is committed beside the published entry when ready." : "it is committed with the entry when it is published."}`, components: [], embeds: [] })
            .catch(error => console.warn("Could not answer /crea publish:", error));
    });
    collector.on("end", (_collected, reason) => {
        if (reason !== "chosen") void interaction.editReply({ content: "The review timed out. Nothing was confirmed. Run `/crea publish` again.", components: [], embeds: [] }).catch(() => {});
    });
}
