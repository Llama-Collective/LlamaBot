import {
    ActionRowBuilder, ButtonBuilder, ButtonStyle, ChannelType, EmbedBuilder, MessageFlags, StringSelectMenuBuilder,
    RESTJSONErrorCodes, type AnySelectMenuInteraction, type ButtonInteraction, type Interaction, type Snowflake,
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
import { boardText, type BoardRow } from "./ReviewBoard.js";
import { decideSuggestion } from "./Suggestions.js";

/**
 * The staff review board (decision 74; flag reviewBoard): one message kept up to date in the staff channel set with
 * `/mwa setconfig reviewboardchannel`, listing what waits on reviewers and editors, stuck submissions first, and the
 * agents' suggestions to decide (decisions 73, 81, 85). It is redrawn at most every ten minutes, sooner after activity
 * in a submission, never while a redraw runs. Its select menu opens a suggestion privately with Accept and Reject,
 * for editors, moderators and admins. Prefix `rb-`.
 */

const REFRESH_MS = 10 * 60_000;
const SOON_MS = 60_000;

export type DecisionArgs = { accept: boolean; submissionId: string; id: string };

export const BoardIds = {
    suggestions: bare("rb-sg"),
    decide: codec<DecisionArgs>("rb-d",
        value => [value.accept ? "a" : "r", value.submissionId, value.id],
        args => args.length >= 3 && (args[0] === "a" || args[0] === "r") ? { accept: args[0] === "a", submissionId: args[1], id: args[2] } : null),
} as const;

type BoardClock = { refreshedAt: number; dirtyAt: number | null; queue: WorkQueue };
const clocks = new WeakMap<GuildHolder, BoardClock>();

function clock(holder: GuildHolder): BoardClock {
    let entry = clocks.get(holder);
    if (!entry) {
        entry = { refreshedAt: 0, dirtyAt: null, queue: new WorkQueue() };
        clocks.set(holder, entry);
    }
    return entry;
}

/** Something changed in a submission: the board is redrawn within a minute or so. */
export function markBoardDirty(holder: GuildHolder, now = Date.now()): void {
    if (!isFeatureOn(holder, "reviewBoard")) return;
    const entry = clock(holder);
    if (entry.dirtyAt === null) entry.dirtyAt = now;
}

export function isStaff(interaction: Interaction, holder: GuildHolder): boolean {
    return isEditor(interaction, holder) || isModerator(interaction) || isAdmin(interaction);
}

function canDecide(interaction: Interaction, holder: GuildHolder, suggestion: StaffSuggestion): boolean {
    if (suggestion.kind === "relation" && !isFeatureOn(holder, "archiveHealth")) return false;
    return suggestion.kind === "move" ? isStaff(interaction, holder) : isEditor(interaction, holder) || isAdmin(interaction);
}

/** The board's embed and its suggestion menu. */
export async function boardMessage(holder: GuildHolder, now = Date.now()): Promise<{ embeds: EmbedBuilder[]; components: ActionRowBuilder<StringSelectMenuBuilder>[] }> {
    const { rows } = await collectRows(holder, now);
    const extra = await renderBoardSections(holder, now);
    const embed = new EmbedBuilder()
        .setTitle("Review board")
        .setDescription(boardText(rows, "all", null, now, extra))
        .setFooter({ text: "View all pages with /review queue · Updated" })
        .setTimestamp(now);
    const menu = suggestionMenu(rows);
    return { embeds: [embed], components: menu ? [new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(menu)] : [] };
}

function suggestionMenu(rows: readonly BoardRow[]): StringSelectMenuBuilder | null {
    const options = rows.flatMap(row => row.suggestions.map(suggestion => ({
        label: `${row.name}`.slice(0, 100) || "Unnamed",
        description: suggestion.text.slice(0, 100),
        value: `${row.id}:${suggestion.id}`,
    }))).slice(0, 25);
    if (options.length === 0) return null;
    return new StringSelectMenuBuilder().setCustomId(BoardIds.suggestions.write()).setPlaceholder("Decide a suggestion…").addOptions(options);
}

/** Redraws the board when due. Called from the guild's loop every second; costs nothing with the flag off. */
export function refreshBoardIfDue(holder: GuildHolder, now = Date.now()): void {
    if (!isFeatureOn(holder, "reviewBoard")) return;
    const channelId = holder.getConfigManager().getConfig(GuildConfigs.REVIEW_BOARD_CHANNEL_ID);
    if (!channelId) return;
    const entry = clock(holder);
    const due = now - entry.refreshedAt >= REFRESH_MS || (entry.dirtyAt !== null && now - entry.dirtyAt >= SOON_MS);
    if (!due || entry.queue.inFlight) return;
    refreshBoard(holder, channelId).catch(error => console.error("Failed to refresh the review board:", error));
}

/** A scheduled redraw and a requested one can overlap. Read the rows only after the previous edit finishes. */
export async function refreshBoard(holder: GuildHolder, channelId: Snowflake): Promise<void> {
    const entry = clock(holder);
    await entry.queue.run(async () => {
        entry.dirtyAt = null;
        try {
            await writeBoard(holder, channelId);
        } finally {
            entry.refreshedAt = Date.now();
        }
    });
}

async function writeBoard(holder: GuildHolder, channelId: Snowflake): Promise<void> {
    const config = holder.getConfigManager();
    const current = () => isFeatureOn(holder, "reviewBoard") && config.getConfig(GuildConfigs.REVIEW_BOARD_CHANNEL_ID) === channelId;
    if (!current()) return;
    const channel = await holder.getGuild().channels.fetch(channelId);
    if (!channel || channel.type !== ChannelType.GuildText) return;
    const content = { ...await boardMessage(holder), allowedMentions: { parse: [] } };
    if (!current()) return;
    const messageId = config.getConfig(GuildConfigs.REVIEW_BOARD_MESSAGE_ID);
    if (messageId) {
        try {
            await channel.messages.edit(messageId, content);
            return;
        } catch (error) {
            // Only a deleted board warrants a new post. A temporary Discord failure must leave the id intact.
            if ((error as { code?: number })?.code !== RESTJSONErrorCodes.UnknownMessage) throw error;
        }
    }
    const posted = await Notifier.send("digest", channel, content);
    config.setConfig(GuildConfigs.REVIEW_BOARD_MESSAGE_ID, posted.id);
    await config.saveConfig();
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
        const submission = submissionId ? await guildHolder.getSubmissionsManager().getSubmission(submissionId) : null;
        const suggestion = submission?.getConfigManager().getConfig(SubmissionConfigs.STAFF_SUGGESTIONS).find(entry => entry.id === id);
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
            new ButtonBuilder().setCustomId(BoardIds.decide.write({ accept: true, submissionId, id })).setLabel("Accept").setStyle(ButtonStyle.Success),
            new ButtonBuilder().setCustomId(BoardIds.decide.write({ accept: false, submissionId, id })).setLabel("Reject").setStyle(ButtonStyle.Secondary),
        );
        await interaction.reply({
            content: `**${suggestion.text}**\nIn ${url}\nWhy: ${suggestion.evidence || "no reason given"}`.slice(0, 2000),
            components: [row],
            flags: MessageFlags.Ephemeral,
            allowedMentions: { parse: [] },
        });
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
        return new ButtonBuilder().setCustomId(this.customId.write(args)).setLabel(args.accept ? "Accept" : "Reject").setStyle(ButtonStyle.Secondary);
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
        const suggestion = submission.getConfigManager().getConfig(SubmissionConfigs.STAFF_SUGGESTIONS).find(entry => entry.id === args.id);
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
        await submission.statusUpdated().catch(() => { });
    }
}

// Activity in a submission redraws the board soon.
onSubmissionStarted("review-board", async submission => markBoardDirty(submission.getGuildHolder()));
onRevisionPosted("review-board", async submission => markBoardDirty(submission.getGuildHolder()));
onSubmissionMessage("review-board", async submission => markBoardDirty(submission.getGuildHolder()));
