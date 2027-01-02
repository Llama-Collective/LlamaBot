import { randomUUID } from "node:crypto";
import {
    ButtonStyle, LabelBuilder, MessageFlags, ModalBuilder, StringSelectMenuBuilder, escapeMarkdown,
    type ButtonInteraction, type GuildMember, type Message, type ModalSubmitInteraction,
} from "discord.js";
import type { GuildHolder } from "../GuildHolder.js";
import { one } from "../components/CustomIds.js";
import { PublishAddSummaryModal } from "../components/modals/PublishAddSummaryModal.js";
import { isFeatureOn } from "../features/Features.js";
import { answerEphemeral } from "../interaction/Reply.js";
import { beginTool, type ToolInteraction } from "../interaction/ToolInput.js";
import { publishFromInteraction } from "../interaction/PublishSubmission.js";
import type { Button } from "../interface/Button.js";
import type { Modal } from "../interface/Modal.js";
import { Notifier } from "../notify/Notifier.js";
import { canPublishSubmission, isModerator, isEditor } from "../permissions/Permissions.js";
import { RequestError } from "../staff/Actions.js";
import { basis } from "../staff/Target.js";
import type { PublishCommitMessage } from "../submissions/Publish.js";
import type { Submission } from "../submissions/Submission.js";
import { SubmissionConfigs as C } from "../submissions/SubmissionConfigs.js";
import { button, buttons, card, clip, silent } from "../ui/Design.js";
import { BODY_MAX, draftAnnouncement, freshDraft, TITLE_MAX } from "./AnnouncementDraft.js";
import { confirmSession, prepareSession, type PublishSession, type TimelineSelection } from "./PublishSession.js";

type Component = ButtonInteraction | ModalSubmitInteraction;
type Request = {
    details?: PublishCommitMessage;
    silent?: boolean;
    refresh?: boolean;
    reprocessImages?: boolean;
    editorCommand?: boolean;
    /** The staff assistant additionally verifies its original message, target and audience. */
    authorize?: (interaction?: Component) => Promise<GuildMember>;
};
type Review = Request & {
    actor: string; channel: string; target: string; panel: string; shared: boolean;
    expected: string; draftBasis?: string; expires: number; heading: string;
    title: string; body: string; fallback: boolean; session?: PublishSession;
};
const actionId = one("publication");
const formId = one("publication-form");
const key = (holder: GuildHolder, id: string) => `publication:${holder.getGuildId()}:${id}`;
const expired = "This preview expired or belongs to another editor. Open Publish again.";
const changed = "The submission changed. Review the latest publication before confirming.";
const perPage = 25;

function selection(review: Review) {
    return review.session && "active" in review.session ? review.session : undefined;
}

function preview(review: Review, token: string) {
    const make = (action: string, label: string, style = ButtonStyle.Secondary) =>
        button(actionId.write(action + ":" + token), label, style);
    const actions = buttons(make("confirm", "Publish", ButtonStyle.Success), make("edit", "Edit summary"));
    const components = [actions];
    const details = [
        `**${escapeMarkdown(review.heading)}** · <#${review.target}>`,
        review.silent ? "**Git history only** · No archive update" : "**Archive announcement**",
        review.fallback && "A generated summary was unavailable. Check this change list before publishing.",
        review.title ? `**${review.title}**` : "Use the standard change title.",
        review.body,
        review.refresh && "Create a replacement archive thread.",
        review.reprocessImages && "Regenerate the post images.",
    ];
    const selected = selection(review);
    if (selected) {
        const n = selected.active.length;
        const pages = Math.ceil(n / perPage);
        const count = n - selected.omitted.length;
        const skip = selected.skip || !count;
        details.push(skip ? "**Crea** · Skip this export. Any previous GitHub copy stays in place."
            : `**Crea** · Publish ${count} of ${n} active timeline${n === 1 ? "" : "s"} to GitHub with a public participant and activity index.${selected.omitted.length ? " Required parent history is kept." : ""}`);
        if (!skip && selected.omitted.length) {
            const omitted = selected.omitted.slice(0, 30).map(id => "#" + id).join(", ");
            details.push("Leave out " + omitted + (selected.omitted.length > 30 ? " …" : ""));
        }
        const timelines = make("timelines", pages > 1 ? `Timelines ${selected.page + 1}/${pages}` : "Adjust timelines");
        if (pages > 1) components.push(buttons(make("prev", "Previous").setDisabled(!selected.page), timelines,
            make("next", "Next").setDisabled(selected.page + 1 >= pages)));
        else actions.addComponents(timelines);
        actions.addComponents(make("toggle", skip ? "Include session" : "Skip session"));
    } else if (review.session && "notice" in review.session) details.push("**Crea** · " + review.session.notice);
    actions.addComponents(make("cancel", "Cancel"));
    details.push(`<@${review.actor}> can confirm until <t:${Math.floor(review.expires / 1000)}:t>.`);
    return { content: "", embeds: [card("Review publication", "waiting", details.filter(Boolean).join("\n\n"))],
        components, allowedMentions: silent };
}

function save(holder: GuildHolder, token: string, review: Review) {
    holder.getBot().getTempDataStore().addEntry(key(holder, token), review, Math.max(0, review.expires - Date.now()));
}

function lookup(holder: GuildHolder, interaction: Component, id: string) {
    const review: Review | undefined = holder.getBot().getTempDataStore().getEntry(key(holder, id))?.data;
    if (!review || interaction.guildId !== holder.getGuildId() || interaction.user.id !== review.actor ||
        interaction.channelId !== review.channel || interaction.message?.id !== review.panel || Date.now() >= review.expires ||
        interaction.message.flags.has(MessageFlags.Ephemeral) === review.shared) return;
    return review;
}

async function verify(holder: GuildHolder, interaction: Component, review: Review) {
    if (review.expires <= Date.now() || !interaction.inCachedGuild()) throw new RequestError(expired);
    const sub = await holder.getSubmissionsManager().getSubmission(review.target);
    if (!sub || sub.getGuildHolder() !== holder || sub.getId() !== review.target || basis(sub) !== review.expected ||
        sub.publishingInProgress || sub.getRevisionsManager().isUpdating || !sub.isPublishable()) throw new RequestError(changed);
    if (!!review.draftBasis !== isFeatureOn(holder, "aiAnnouncements")) throw new RequestError(changed);
    if (!review.authorize && (review.channel !== review.target || !canPublishSubmission(interaction, sub) ||
        (review.editorCommand && !isEditor(interaction, holder) && !isModerator(interaction)))) throw new RequestError(expired);
    const member = review.authorize ? await review.authorize(interaction) : interaction.member;
    if (member.id !== review.actor || member.user.bot) throw new RequestError(expired);
    return { sub, member };
}

/** Compose outside the submission queue. The draft writer takes that queue only to save fresh text. */
export async function reviewPublication(sub: Submission, source: ToolInteraction | Message<true>, actor: GuildMember, options: Request = {}) {
    const shared = !("deferReply" in source);
    const expected = basis(sub);
    if (!shared) {
        await beginTool(source);
        await source.editReply({content:"Preparing the announcement and checking for saved tests…", embeds:[], components:[]});
    } else if ("sendTyping" in source.channel) void source.channel.sendTyping().catch(() => {});
    try {
        await preparePreview(sub, source, actor, options, expected);
    } catch (error) {
        if (shared || options.authorize) throw error;
        await source.editReply({content: error instanceof RequestError ? error.message :
            "Couldn’t prepare the preview. Nothing was published. Please retry.", embeds: [], components: [], allowedMentions: silent});
    }
}

async function preparePreview(sub: Submission, source: ToolInteraction | Message<true>, actor: GuildMember, options: Request, expected: string) {
    const holder = sub.getGuildHolder();
    const shared = !("deferReply" in source);
    const ai = isFeatureOn(holder, "aiAnnouncements");
    const [draft, session] = await Promise.all([
        ai ? freshDraft(sub).then(current => current ?? draftAnnouncement(sub)) : null,
        prepareSession(sub, actor),
    ]);
    if ((ai && !draft) || basis(sub) !== expected || !sub.isPublishable()) throw new RequestError(changed);
    await options.authorize?.();
    const title = options.details?.message?.trim() || draft?.title || "";
    const body = options.details?.detailedDescription?.trim() || draft?.body || "";
    if (title.length > TITLE_MAX || body.length > BODY_MAX) throw new RequestError("Use up to 200 characters for the title and 1,000 for the summary.");
    const review: Review = {
        ...options, actor: actor.id, target: sub.getId(), expected, channel: source.channelId, panel: "", shared,
        expires: Date.now() + 10 * 60_000, draftBasis: draft?.basis, heading: sub.getConfigManager().getConfig(C.NAME),
        title, body,
        silent: options.silent ?? (draft?.size === "trivial"), fallback: draft?.source === "facts", session,
    };
    const token = randomUUID();
    const payload = preview(review, token);
    const panel = shared ? await Notifier.reply("command-output", source, {...payload, flags:[MessageFlags.SuppressNotifications]})
        : await source.editReply(payload);
    review.panel = panel.id;
    save(holder, token, review);
}

function form(review: Review, token: string, timelines: boolean) {
    if (!timelines) {
        return new PublishAddSummaryModal().summaryForm(formId.write("edit:" + token), {
            title: review.title, body: review.body, size: review.silent ? "trivial" : "major",
        }).setTitle("Edit publication summary");
    }
    const choice = selection(review);
    if (!choice) throw new RequestError(expired);
    const rows = pageRows(choice);
    const line = (text?: string | null) => text?.replace(/\s+/g, " ").trim();
    const options = new StringSelectMenuBuilder().setCustomId("include").setRequired(false).setMinValues(0)
        .setMaxValues(rows.length).setPlaceholder("Choose timelines to include").setOptions(rows.map(row => ({
            value: String(row.branch), label: clip(`#${row.branch} · ${line(row.name) || "Unnamed timeline"}`, 100),
            description: clip([line(row.ownerName), row.parent !== null && "From #" + row.parent].filter(Boolean).join(" · "), 100) || undefined,
            default: !choice.skip && !choice.omitted.includes(row.branch),
        })));
    return new ModalBuilder().setCustomId(formId.write("timelines:" + token)).setTitle("GitHub session copy")
        .addLabelComponents(new LabelBuilder().setLabel("Include these timelines")
            .setDescription("Only this page changes. Keep at least one to export. The live session stays unchanged.")
            .setStringSelectMenuComponent(options));
}

function pageRows(choice: TimelineSelection) {
    return choice.active.slice(choice.page * perPage, (choice.page + 1) * perPage);
}

async function replace(holder: GuildHolder, interaction: Component, review: Review) {
    const token = randomUUID();
    await interaction.editReply(preview(review, token));
    save(holder, token, review);
}

function failure(error: unknown) {
    return error instanceof RequestError ? error.message : "Couldn’t finish the publication review. Check the archive before retrying.";
}

export class PublicationButton implements Button<string> {
    readonly queuesTarget = true;
    readonly customId = actionId;
    getID() { return actionId.id; }
    getBuilder() { return button(actionId.write("expired"), "Review publication"); }

    async execute(holder: GuildHolder, interaction: ButtonInteraction, input: string) {
        const [action, token, extra] = input.split(":");
        const review = lookup(holder, interaction, token);
        if (!review || extra !== undefined || !["confirm","cancel","edit","timelines","toggle","prev","next"].includes(action))
            return answerEphemeral(interaction, expired);
        if (action === "edit" || action === "timelines") {
            try {
                await verify(holder, interaction, review);
                if (!lookup(holder, interaction, token)) throw new RequestError(expired);
                await interaction.showModal(form(review, token, action === "timelines"));
            } catch (error) { await answerEphemeral(interaction, failure(error)); }
            return;
        }
        holder.getBot().getTempDataStore().removeEntry(key(holder, token));
        const separate = action === "confirm" && review.shared;
        if (separate) await interaction.deferReply({flags: MessageFlags.Ephemeral});
        else await interaction.deferUpdate();
        try {
            if (action === "cancel") {
                await interaction.editReply({ content: "Publication cancelled.", embeds: [], components: [], allowedMentions: silent });
                return;
            }
            const { sub } = await verify(holder, interaction, review);
            if (action !== "confirm") {
                const plan = selection(review);
                if (!plan) throw new RequestError(expired);
                if (action === "toggle") {
                    plan.skip = !plan.skip;
                    if (!plan.skip && plan.omitted.length === plan.active.length) plan.omitted = [];
                } else {
                    plan.page += action === "next" ? 1 : -1;
                    if (plan.page < 0 || !pageRows(plan).length) throw new RequestError(expired);
                }
                return await replace(holder, interaction, review);
            }
            await interaction.editReply({content:"Checking the publication…", embeds:[], components:[]});
            const published = await sub.run(async () => {
                const { sub: current, member } = await verify(holder, interaction, review);
                if (current !== sub) throw new RequestError(changed);
                const session = await confirmSession(current, member, review.session);
                return publishFromInteraction(sub, interaction, {
                    staffRequest: true, details: {message: review.title, detailedDescription: review.body},
                    silent: review.silent, refresh: review.refresh, reprocessImages: review.reprocessImages, basis: review.draftBasis, session,
                });
            });
            if (separate) await interaction.message.edit({ content: published ? `Published <#${review.target}> · <@${review.actor}>`
                : "Publication did not finish. Check the submission before retrying.", embeds: [], components: [], allowedMentions: silent }).catch(() => {});
        } catch (error) {
            if (separate) await interaction.message.edit({ content:"Review expired. Check the submission before trying again.", embeds:[], components:[] }).catch(() => {});
            await interaction.editReply({content:failure(error), embeds:[], components:[], allowedMentions:silent});
        }
    }
}

export class PublicationModal implements Modal<string> {
    readonly queuesTarget = true;
    readonly customId = formId;
    getID() { return formId.id; }
    getBuilder(review: Review, id: string) { return form(review, id, false); }

    async execute(holder: GuildHolder, interaction: ModalSubmitInteraction, input: string) {
        const [action, token, extra] = input.split(":");
        const review = lookup(holder, interaction, token);
        if (!review || extra !== undefined || !interaction.isFromMessage() || !["edit", "timelines"].includes(action))
            return answerEphemeral(interaction, expired);
        holder.getBot().getTempDataStore().removeEntry(key(holder, token));
        await interaction.deferUpdate();
        try {
            await verify(holder, interaction, review);
            if (action === "edit") {
                review.title = interaction.fields.getTextInputValue("titleInput").trim();
                review.body = interaction.fields.getTextInputValue("detailInput").trim();
                const where = interaction.fields.getStringSelectValues("whereInput")[0];
                if (!["announce","git"].includes(where) || review.title.length > TITLE_MAX || review.body.length > BODY_MAX)
                    throw new RequestError(expired);
                review.silent = where === "git";
                review.fallback = false;
            } else {
                const plan = selection(review);
                if (!plan) throw new RequestError(expired);
                const page = new Set(pageRows(plan).map(row => row.branch));
                const values = interaction.fields.getStringSelectValues("include");
                if (values.some(value => !page.has(Number(value)) || value !== String(Number(value)))) throw new RequestError(expired);
                const picked = new Set(values.map(Number));
                const previous = new Set(plan.skip ? plan.active.map(row => row.branch) : plan.omitted);
                plan.omitted = plan.active.map(row => row.branch).filter(id => page.has(id) ? !picked.has(id) : previous.has(id));
                plan.skip = plan.omitted.length === plan.active.length;
            }
            await replace(holder, interaction, review);
        } catch (error) {
            await interaction.editReply({content:failure(error), embeds:[], components:[], allowedMentions:silent});
        }
    }
}
