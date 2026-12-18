import { EmbedBuilder, MessageFlags, type ActionRowBuilder, type MessageActionRowComponentBuilder, type RepliableInteraction } from "discord.js";
import type { GuildHolder } from "../../GuildHolder.js";
import { isFeatureOn } from "../../features/Features.js";
import { answerEphemeral } from "../../interaction/Reply.js";
import { withSubmission } from "../../interaction/SubmissionGuard.js";
import { embedChars, packBySize } from "../../review/MessagePacking.js";
import { diffBlock, diffCounts, lineDiff } from "../../review/TextDiff.js";
import { postToMarkdown } from "../../utils/MarkdownUtils.js";
import { splitIntoChunks } from "../../utils/StringUtils.js";
import type { Revision, RevisionReference } from "../Revision.js";
import type { Submission } from "../Submission.js";
import type { RevisionSource } from "../SubmissionState.js";

/**
 * What the panel's own buttons and menus share (plan §11.3 A, B, I): the check that the archive has the panel, the
 * revision history, a revision's text and diffs, and sending embeds privately within Discord's message limits.
 */

export const NOT_AVAILABLE = "This is not available in this archive.";

/** The panel's colour. */
export const PANEL_COLOR = "#0099ff";

/** An embed's text holds at most 4,096 characters. */
const EMBED_TEXT = 4096;

/**
 * The submission whose thread the interaction came from, when the archive has the panel on; otherwise answers the
 * person privately and gives null. A panel button sent before the archive turned `panel` off still reaches here.
 */
export async function panelSubmission(guildHolder: GuildHolder, interaction: RepliableInteraction): Promise<Submission | null> {
    if (!isFeatureOn(guildHolder, "panel")) {
        await answerEphemeral(interaction, NOT_AVAILABLE);
        return null;
    }
    return withSubmission(guildHolder, interaction, null);
}

export type HistoryEntry = {
    /** From 1, oldest first. */
    number: number;
    ref: RevisionReference;
    /** Null when the revision's file cannot be read. */
    revision: Revision | null;
};

/** The submission's revisions, newest first, at most `limit` of them. */
export async function loadHistory(submission: Submission, limit = 25): Promise<HistoryEntry[]> {
    const revisions = submission.getRevisionsManager();
    const refs = revisions.getRevisionsList();
    const newest = refs.map((ref, index) => ({ ref, number: index + 1 })).reverse().slice(0, limit);
    return Promise.all(newest.map(async ({ ref, number }) => ({ number, ref, revision: await revisions.getRevisionById(ref.id) })));
}

/** A revision's number in the history, from 1 (0 when it is not listed). */
export function revisionNumberOf(submission: Submission, revisionId: string): number {
    return submission.getRevisionsManager().getRevisionsList().findIndex(ref => ref.id === revisionId) + 1;
}

const SOURCE_WORDS: Record<RevisionSource, string> = {
    extraction: "drafted from the thread",
    manual: "edited by hand",
    "ai-edit": "AI edit",
    trivial: "small fix",
    adopt: "file adopted",
    restore: "restored",
};

/** Whether the revision was made before revisions recorded who made them and why. */
export function isEarlierRevision(revision: Revision): boolean {
    return revision.by === undefined && revision.source === undefined;
}

/** Who made a revision: a mention, "LlamaBot" when the bot made it on its own, or null for an earlier revision. */
export function revisionAuthor(revision: Revision): string | null {
    if (revision.by) return `<@${revision.by}>`;
    return isEarlierRevision(revision) ? null : "LlamaBot";
}

/** One line of the history: "**rev 4** (current) · <@alice> · <t:…:R> · clarified the input side · edited by hand". */
export function historyLine(entry: HistoryEntry): string {
    const head = `**rev ${entry.number}**${entry.ref.isCurrent ? " (current)" : ""}`;
    const revision = entry.revision;
    if (!revision) return `${head} · could not be read`;
    const when = `<t:${Math.floor(revision.timestamp / 1000)}:R>`;
    if (isEarlierRevision(revision)) return `${head} · earlier revision · ${when}`;
    const parts = [head, revisionAuthor(revision) ?? "LlamaBot", when];
    const summary = revision.summary?.trim().replaceAll("\n", " ");
    if (summary) parts.push(summary.slice(0, 200));
    if (revision.source) parts.push(SOURCE_WORDS[revision.source]);
    return parts.join(" · ");
}

/** The revision's post as Markdown (what the diff compares). */
export function revisionText(submission: Submission, revision: Revision): string {
    return postToMarkdown(revision.records, revision.styles, submission.getGuildHolder().getSchemaStyles());
}

/** Text as embeds of at most 4,096 characters each, the first with the title. */
export function textEmbeds(title: string, text: string): EmbedBuilder[] {
    const chunks = splitIntoChunks(text.trim() === "" ? "(empty)" : text, EMBED_TEXT);
    return chunks.map((chunk, index) => new EmbedBuilder()
        .setColor(PANEL_COLOR)
        .setTitle(index === 0 ? title : `${title} (part ${index + 1})`)
        .setDescription(chunk));
}

/** An embed with the diff from `before` to `after`, cut to fit, and how many lines changed. */
export function diffEmbed(title: string, before: string, after: string): EmbedBuilder {
    const block = diffBlock(before, after, EMBED_TEXT);
    const { added, removed } = diffCounts(lineDiff(before, after));
    const embed = new EmbedBuilder().setColor(PANEL_COLOR).setTitle(title).setDescription(block ?? "No differences in the text.");
    if (block) embed.setFooter({ text: `${added} line${added === 1 ? "" : "s"} added · ${removed} removed` });
    return embed;
}

/**
 * Sends embeds privately to the person who acted, split across messages to respect Discord's 10 embeds and 6,000
 * characters per message; the components go on the last message. Answers a deferred interaction by editing its reply.
 */
export async function sendEmbeds(
    interaction: RepliableInteraction,
    embeds: readonly EmbedBuilder[],
    components: ActionRowBuilder<MessageActionRowComponentBuilder>[] = [],
): Promise<void> {
    const groups = packBySize(embeds.map(embed => embedChars(embed.data)));
    if (groups.length === 0) groups.push([]);
    for (let index = 0; index < groups.length; index++) {
        const options = {
            embeds: groups[index].map(i => embeds[i]),
            components: index === groups.length - 1 ? components : [],
            allowedMentions: { parse: [] },
        };
        if (index === 0 && interaction.deferred && !interaction.replied) {
            await interaction.editReply(options);
        } else if (index === 0 && !interaction.deferred && !interaction.replied) {
            await interaction.reply({ ...options, flags: MessageFlags.Ephemeral });
        } else {
            await interaction.followUp({ ...options, flags: MessageFlags.Ephemeral });
        }
    }
}
