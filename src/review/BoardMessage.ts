import { buttons, canIllustrate, clip, page, type Controls } from "../ui/Design.js";
import { BoardAssignButton } from "./BoardAssignment.js";
import { claimButton, queueShortcut } from "./ReviewQueue.js";
import { openWorkload } from "../staff/StaffHome.js";
import {
    ActionRowBuilder,
    ButtonBuilder,
    ButtonStyle,
    ChannelType,
    ComponentType,
    MessageFlags,
    StringSelectMenuBuilder,
    RESTJSONErrorCodes,
    type AnySelectMenuInteraction,
    type ButtonInteraction,
    type Interaction,
    type Snowflake,
    type TextChannel,
} from "discord.js";
import { bare, codec } from "../components/CustomIds.js";
import { GuildConfigs } from "../config/GuildConfigs.js";
import { isFeatureOn } from "../features/Features.js";
import type { GuildHolder } from "../GuildHolder.js";
import type { Button } from "../interface/Button.js";
import type { Menu } from "../interface/Menu.js";
import { answerEphemeral } from "../interaction/Reply.js";
import { Notifier } from "../notify/Notifier.js";
import { isAdmin, isEditor, isModerator } from "../permissions/Permissions.js";
import { SubmissionConfigs } from "../submissions/SubmissionConfigs.js";
import type { StaffSuggestion } from "../submissions/SubmissionState.js";
import { onRevisionPosted, onSubmissionMessage, onSubmissionStarted } from "../submissions/SubmissionHooks.js";
import { WorkQueue } from "../utils/WorkQueue.js";
import { renderBoardSections } from "./BoardSections.js";
import { collectRows } from "./BoardRows.js";
import { boardRows, boardText, isStuck, type BoardRow } from "./ReviewBoard.js";
import { reviewCard } from "./ReviewPreview.js";
import { previewChecks } from "../crea/PreviewImage.js";
import { checkedEdit } from "../ui/Outbound.js";
import { retireOutput } from "../support/RemovalLimits.js";
import { decideSuggestion } from "./Suggestions.js";

/**
 * The staff review board (decision 74; flag reviewBoard): a stable first message with continuation pages in the staff channel set with
 * `/mwa setconfig reviewboardchannel`, listing what waits on reviewers and editors, stuck submissions first, and the
 * agents' suggestions to decide (decisions 73, 81, 85). It is redrawn at most every ten minutes, sooner after activity
 * in a submission, never while a redraw runs. Its select menu opens a suggestion privately with Accept and Reject,
 * for editors, moderators and admins. Prefix `rb-`.
 */

const REFRESH_MS = 10 * 60_000;
const SOON_MS = 60_000;
const REVIEW_MS = 5_000;

export type DecisionArgs = { accept: boolean; submissionId: string; id: string };

export const BoardIds = {
    suggestions: bare("rb-sg"),
    decide: codec<DecisionArgs>(
        "rb-d",
        (value) => [value.accept ? "a" : "r", value.submissionId, value.id],
        (args) =>
            args.length >= 3 && (args[0] === "a" || args[0] === "r")
                ? { accept: args[0] === "a", submissionId: args[1], id: args[2] }
                : null
    ),
} as const;

type BoardClock = { refreshedAt: number; dueAt: number | null; queue: WorkQueue };
const clocks = new WeakMap<GuildHolder, BoardClock>();

function clock(holder: GuildHolder): BoardClock {
    let entry = clocks.get(holder);
    if (!entry) {
        entry = { refreshedAt: 0, dueAt: null, queue: new WorkQueue() };
        clocks.set(holder, entry);
    }
    return entry;
}

/** Coalesce chat. Reviewer actions can bring an existing refresh forward, never push it back. */
export function markBoardDirty(holder: GuildHolder, now = Date.now(), cause: "activity" | "review" = "activity"): void {
    if (!isFeatureOn(holder, "reviewBoard")) return;
    const entry = clock(holder);
    entry.dueAt = Math.min(entry.dueAt ?? Infinity, now + (cause === "review" ? REVIEW_MS : SOON_MS));
}

export function isStaff(interaction: Interaction, holder: GuildHolder): boolean {
    return isEditor(interaction, holder) || isModerator(interaction) || isAdmin(interaction);
}

function canDecide(interaction: Interaction, holder: GuildHolder, suggestion: StaffSuggestion): boolean {
    if (suggestion.kind === "relation" && !isFeatureOn(holder, "archiveHealth")) return false;
    return suggestion.kind === "move" ? isStaff(interaction, holder) : isEditor(interaction, holder) || isAdmin(interaction);
}

/** One toolbar per board. A review and its controls always move together when the queue changes. */
export async function boardPages(
    rows: readonly BoardRow[],
    now: number,
    extra: readonly { title: string; lines: string[] }[],
    options: { assignments: boolean; workload: boolean; art: boolean }
) {
    const waiting = boardRows(rows, "all", null, now);
    const pending = rows.some((row) => row.suggestions.length > 0);
    const overdue = waiting.some((row) => isStuck(row, now));
    const active = waiting.length > 0 || pending || extra.length > 0;
    const toolbar = [queueShortcut("all", "Browse queue", ButtonStyle.Primary)];
    if (options.assignments) toolbar.push(queueShortcut("assigned", "Assigned to me"));
    if (options.assignments && options.workload) toolbar.push(openWorkload().setLabel("Editor workload"));
    const headerControls: Controls[] = [buttons(...toolbar)];
    const menu = suggestionMenu(rows);
    if (menu) headerControls.push(new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(menu));
    const total = Math.max(1, Math.ceil(waiting.length / 4));
    return Promise.all(Array.from({ length: total }, (_, index) => {
        const start = index * 4;
        const group = waiting.slice(start, start + 4);
        const sections = group.map(row => {
            const { links, ...detail } = reviewCard(row, now);
            if (options.assignments) {
                const claim = claimButton(row, true);
                if (claim) links.push(claim);
                links.push(new BoardAssignButton().getBuilder(row));
            }
            return { ...detail, divide: true, controls: links.length ? buttons(...links) : undefined };
        });
        // Four thumbnails and four full action rows take 32 components. With both header rows
        // the first page uses all 40, so the continuation marker belongs only on later pages.
        return page({
            title: index ? `Reviews ${start + 1}–${start + group.length}` : "Review board",
            description: index ? undefined : boardText(rows, "all", null, now, extra, 2500, false),
            tone: group.some(row => isStuck(row, now)) ? "waiting" : active ? "teal" : "muted",
            icon: overdue ? "overdue" : active ? "board" : "clear",
            headerControls: index ? undefined : headerControls,
            sections,
            footer: index ? `Review board  ·  ${index + 1} of ${total}` : undefined,
        }, !index && options.art);
    }));
}
export async function boardCard(...args: Parameters<typeof boardPages>) {
    return (await boardPages(...args))[0];
}

async function boardMessages(holder: GuildHolder, now = Date.now(), art = false) {
    const { rows } = await collectRows(holder, now, true);
    const waiting = boardRows(rows, "all", null, now);
    for (let i = 0; i < waiting.length; i += 4) {
        await Promise.all(
            waiting.slice(i, i + 4).map(async (row) => {
                if (row.preview?.image) row.preview.image = await previewChecks.image(row.preview.image);
            })
        );
    }
    const extra = await renderBoardSections(holder, now);
    return boardPages(rows, now, extra, {
        art,
        assignments: isFeatureOn(holder, "editorAssignments"),
        workload: isFeatureOn(holder, "staffAssistant"),
    });
}

/** Preserve legacy decision ids. The menu itself pages without moving the shared board for other reviewers. */
export function suggestionMenu(rows: readonly BoardRow[], request = 1): StringSelectMenuBuilder | null {
    const choices = rows.flatMap((row) => row.suggestions.map((suggestion) => ({ row, suggestion })));
    if (!choices.length) return null;
    const size = choices.length <= 25 ? 25 : 23;
    const pages = Math.ceil(choices.length / size);
    const index = Math.min(pages, Math.max(1, request));
    const suffix = pages > 1 ? `  ·  ${index}/${pages}` : "";
    const menu = new StringSelectMenuBuilder()
        .setCustomId(BoardIds.suggestions.write())
        .setPlaceholder("Preview a suggested change" + suffix);
    if (index > 1) menu.addOptions({ label: "Previous suggestions", value: `page:${index - 1}` });
    for (const { row, suggestion } of choices.slice((index - 1) * size, index * size)) {
        menu.addOptions({
            label: clip(row.name.replace(/\s+/g, " ").trim() || "Untitled", 100),
            description: clip(suggestion.text.replace(/\s+/g, " ").trim() || "Review details", 100),
            value: `${row.id}:${suggestion.id}`,
        });
    }
    if (index < pages) menu.addOptions({ label: "More suggestions", value: `page:${index + 1}` });
    return menu;
}

/** Redraws the board when due. Called from the guild's loop every second; costs nothing with the flag off. */
export function refreshBoardIfDue(holder: GuildHolder, now = Date.now()): void {
    if (!isFeatureOn(holder, "reviewBoard")) return;
    const channelId = holder.getConfigManager().getConfig(GuildConfigs.REVIEW_BOARD_CHANNEL_ID);
    if (!channelId) return;
    const entry = clock(holder);
    const due = now - entry.refreshedAt >= REFRESH_MS || (entry.dueAt !== null && now >= entry.dueAt);
    if (!due || entry.queue.inFlight) return;
    refreshBoard(holder, channelId).catch((error) => console.error("Failed to refresh the review board:", error));
}

/** A scheduled redraw and a requested one can overlap. Read the rows only after the previous edit finishes. */
export async function refreshBoard(holder: GuildHolder, channelId: Snowflake): Promise<void> {
    const entry = clock(holder);
    await entry.queue.run(async () => {
        entry.dueAt = null;
        try {
            await writeBoard(holder, channelId);
        } finally {
            entry.refreshedAt = Date.now();
        }
    });
}

async function writeBoard(holder: GuildHolder, channelId: Snowflake): Promise<void> {
    const config = holder.getConfigManager();
    const current = () =>
        isFeatureOn(holder, "reviewBoard") && config.getConfig(GuildConfigs.REVIEW_BOARD_CHANNEL_ID) === channelId;
    if (!current()) return;
    const channel = await holder.getGuild().channels.fetch(channelId);
    if (!channel || channel.type !== ChannelType.GuildText) return;
    const me = holder.getGuild().members?.me;
    const pages = await boardMessages(holder, Date.now(), !!me && canIllustrate(channel.permissionsFor(me)));
    await writePages(holder, channel, channelId, pages);
}

/**
 * Preserve the original board link. A missing middle page shifts later messages up a slot so the
 * order in the channel never reverses. Persist each new ID before sending another page. Only known
 * continuations of this exact board are candidates for automatic retirement.
 */
export async function writePages(
    holder: GuildHolder,
    channel: TextChannel,
    channelId: string,
    pages: Awaited<ReturnType<typeof boardPages>>
) {
    const config = holder.getConfigManager();
    const current = () =>
        isFeatureOn(holder, "reviewBoard") && config.getConfig(GuildConfigs.REVIEW_BOARD_CHANNEL_ID) === channelId;
    if (!current() || !pages.length) return;
    const first = config.getConfig(GuildConfigs.REVIEW_BOARD_MESSAGE_ID);
    const saved = config.getConfig(GuildConfigs.REVIEW_BOARD_PAGES);
    const more =
        saved.channel === channelId && saved.board === first && Array.isArray(saved.ids)
            ? saved.ids.filter((id) => typeof id === "string" && /^\d{15,20}$/.test(id))
            : [];
    const ids = first ? [...new Set([first, ...more])] : [];
    const save = async () => {
        config.setConfig(GuildConfigs.REVIEW_BOARD_MESSAGE_ID, ids[0] ?? "");
        config.setConfig(GuildConfigs.REVIEW_BOARD_PAGES, { channel: channelId, board: ids[0] ?? "", ids: ids.slice(1) });
        await config.saveConfig();
    };
    for (const [i, page] of pages.entries()) {
        while (current()) {
            if (!ids[i]) {
                const posted = await Notifier.send("digest", channel, {
                    ...page, flags: [MessageFlags.IsComponentsV2, MessageFlags.SuppressNotifications],
                });
                ids.push(posted.id);
                await save();
                break;
            }
            try {
                // Clear the old embed body when converting the original message in place.
                await channel.messages.edit(ids[i], await checkedEdit({ ...page, content: null, embeds: [] }));
                break;
            } catch (error) {
                if ((error as { code?: number })?.code !== RESTJSONErrorCodes.UnknownMessage) throw error;
                ids.splice(i, 1);
                if (ids.length) await save();
            }
        }
    }
    while (current() && ids.length > pages.length) {
        const message = await channel.messages.fetch(ids.at(-1)!).catch((error) => {
            if (error.code !== RESTJSONErrorCodes.UnknownMessage) throw error;
            return null;
        });
        if (!current()) return;
        const container = message?.components?.[0];
        const last = container?.type === ComponentType.Container ? container.components.at(-1) : undefined;
        const footer = last?.type === ComponentType.TextDisplay ? last.content : message?.embeds.at(-1)?.footer?.text;
        if (message && message.channelId === channelId && !message.pinned && /^(?:-# )?Review board  ·  \d+ of \d+$/.test(footer ?? "")) {
            await retireOutput(holder, message, "These reviews have moved up to the main board.");
        }
        ids.pop();
        await save();
    }
}

/** The suggestion picked from the board's menu, privately, with Accept and Reject. */
export class BoardSuggestionMenu implements Menu<void> {
    readonly customId = BoardIds.suggestions;

    getID(): string {
        return this.customId.id;
    }

    getBuilder(): StringSelectMenuBuilder {
        return new StringSelectMenuBuilder().setCustomId(this.customId.write()).setPlaceholder("Decide a suggestion…");
    }

    async execute(guildHolder: GuildHolder, interaction: AnySelectMenuInteraction): Promise<void> {
        if (!isFeatureOn(guildHolder, "reviewBoard") || !isStaff(interaction, guildHolder)) {
            await answerEphemeral(interaction, "Only editors, moderators and admins decide suggestions.");
            return;
        }
        const [submissionId, id] = (interaction.values[0] ?? "").split(":");
        if (submissionId === "page" && /^\d{1,8}$/.test(id)) {
            if (interaction.message.flags.has(MessageFlags.Ephemeral)) await interaction.deferUpdate();
            else await interaction.deferReply({ flags: MessageFlags.Ephemeral });
            const { rows } = await collectRows(guildHolder);
            const menu = suggestionMenu(rows, Number(id));
            await interaction.editReply({
                content: menu ? "Choose a suggestion to review." : "No open suggestions.",
                components: menu ? [new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(menu)] : [],
                allowedMentions: { parse: [] },
            });
            return;
        }
        const submission = submissionId ? await guildHolder.getSubmissionsManager().getSubmission(submissionId) : null;
        const suggestion = submission
            ?.getConfigManager()
            .getConfig(SubmissionConfigs.STAFF_SUGGESTIONS)
            .find((entry) => entry.id === id);
        if (!submission || !suggestion || suggestion.state !== "open") {
            await answerEphemeral(interaction, "That suggestion was already decided.");
            return;
        }
        if (!canDecide(interaction, guildHolder, suggestion)) {
            await answerEphemeral(interaction, "Only editors and admins can decide active tag and relation suggestions.");
            return;
        }
        const url = submission.getConfigManager().getConfig(SubmissionConfigs.SUBMISSION_THREAD_URL);
        const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
            new ButtonBuilder()
                .setCustomId(BoardIds.decide.write({ accept: true, submissionId, id }))
                .setLabel("Accept")
                .setStyle(ButtonStyle.Success),
            new ButtonBuilder()
                .setCustomId(BoardIds.decide.write({ accept: false, submissionId, id }))
                .setLabel("Reject")
                .setStyle(ButtonStyle.Secondary)
        );
        await answerEphemeral(
            interaction,
            `**${suggestion.text}**\n[Open submission](${url})\n${suggestion.evidence || "No supporting notes."}`,
            { components: [row] }
        );
    }
}

/** Accept or Reject, from the private view of one suggestion. */
export class BoardDecisionButton implements Button<DecisionArgs> {
    readonly queuesTarget = true;
    readonly customId = BoardIds.decide;

    getID(): string {
        return this.customId.id;
    }

    getBuilder(args: DecisionArgs): ButtonBuilder {
        return new ButtonBuilder()
            .setCustomId(this.customId.write(args))
            .setLabel(args.accept ? "Accept" : "Reject")
            .setStyle(ButtonStyle.Secondary);
    }

    async execute(guildHolder: GuildHolder, interaction: ButtonInteraction, args: DecisionArgs): Promise<void> {
        if (!isFeatureOn(guildHolder, "reviewBoard") || !isStaff(interaction, guildHolder)) {
            await answerEphemeral(interaction, "Only editors, moderators and admins decide suggestions.");
            return;
        }
        await interaction.deferUpdate();
        const submission = await guildHolder.getSubmissionsManager().getSubmission(args.submissionId);
        if (!submission) {
            await interaction.editReply({ content: "That submission no longer exists.", components: [] });
            return;
        }
        const suggestion = submission
            .getConfigManager()
            .getConfig(SubmissionConfigs.STAFF_SUGGESTIONS)
            .find((entry) => entry.id === args.id);
        if (!suggestion || !canDecide(interaction, guildHolder, suggestion)) {
            await interaction.editReply({ content: "That suggestion is no longer available to you.", components: [] });
            return;
        }
        const problem = await submission.run(() => decideSuggestion(submission, args.id, args.accept, interaction.user.id));
        if (problem) {
            await interaction.editReply({ content: problem, components: [], allowedMentions: { parse: [] } });
            return;
        }
        let done = args.accept ? "Accepted." : "Rejected.";
        if (args.accept && suggestion?.kind === "move" && suggestion.payload.fromMessageId && suggestion.payload.toMessageId) {
            const base = `https://discord.com/channels/${guildHolder.getGuildId()}/${submission.getId()}`;
            done = `Accepted. To move it: right-click the [first message](${base}/${suggestion.payload.fromMessageId}) → Apps → Mark Convo Start, then the [last one](${base}/${suggestion.payload.toMessageId}) → Apps → Mark Convo End.`;
        }
        await interaction.editReply({ content: done, components: [], allowedMentions: { parse: [] } });
        markBoardDirty(guildHolder);
        await submission.statusUpdated().catch(() => {});
    }
}

// Activity in a submission redraws the board soon.
onSubmissionStarted("review-board", async (submission) => markBoardDirty(submission.getGuildHolder()));
onRevisionPosted("review-board", async (submission) => markBoardDirty(submission.getGuildHolder()));
onSubmissionMessage("review-board", async (submission) => markBoardDirty(submission.getGuildHolder()));
