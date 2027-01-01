import { addedSentence, draftChanges, type DraftChanges } from "../agent/DraftSummary.js";
import { previewChecks, submissionPreview } from "../crea/PreviewImage.js";
import { readEmbed } from "../ui/Messages.js";
import { draftChange, reviewStarted, saveReviewChange } from "../review/ReviewChange.js";
import { editExactMessage as editMessage } from "../ui/Outbound.js";
import { retireOutput } from "../support/RemovalLimits.js";
import { EmbedBuilder, MessageFlags, RESTJSONErrorCodes, SnowflakeUtil, type Message, type Snowflake } from "discord.js";
import { RevisionEmbed } from "../embed/RevisionEmbed.js";
import { Notifier } from "../notify/Notifier.js";
import type { SubmissionRecord, SubmissionRecords } from "../utils/MarkdownUtils.js";
import type { Revision } from "./Revision.js";
import type { DraftUpdate, InstallSettings } from "./RevisionManager.js";
import type { Author } from "./Author.js";
import type { Submission } from "./Submission.js";
import { runRevisionHooks } from "./SubmissionHooks.js";
import type { ReviewChange, RevisionSource } from "./SubmissionState.js";

export type RevisionMeta = {
    readonly by: Snowflake | null;
    readonly source: RevisionSource;
    readonly summary?: string;
    /** Bounded comparison passed to the post-save agent in memory only. */
    readonly review?: { changes: DraftChanges; notice: ReviewChange };
};

export type NewRevision = Omit<Revision, "id" | "messageIds" | "by" | "summary" | "source">;

export type ReviewedSettings = { title?: string; authors?: Author[]; install: InstallSettings; summary: string; thread: string };

function unchangedDraft(draft: Revision): DraftUpdate {
    return { draft, async rollback() {}, async finish() {} };
}

/** Replace the one draft. parentRevision is only the expected edit token and never a history link. */
export async function saveDraft(submission: Submission, input: NewRevision, meta: RevisionMeta, reviewed?: ReviewedSettings): Promise<Revision> {
    let reviewSummary = "";
    let changes: DraftChanges | undefined;
    let unchanged = false;
    const draft = await submission.getRevisionsManager().updateDraft(input.parentRevision, async current => {
        const delta = describeChange(current?.records ?? null, input.records);
        if (current && reviewStarted(submission) && meta.source !== "trivial" && (meta.by || meta.source === "extraction")) {
            const reordered = JSON.stringify(Object.keys(current.records)) !== JSON.stringify(Object.keys(input.records));
            const formatting = JSON.stringify(current.styles) !== JSON.stringify(input.styles);
            if (delta === "no text changes" && !reordered && !formatting && JSON.stringify(current.references) === JSON.stringify(input.references)) {
                // A resubmitted form must not invalidate review visits or outstanding proposals.
                unchanged = true;
                return unchangedDraft(current);
            }
            if (delta !== "no text changes") {
                changes = draftChanges(current.records, input.records);
                reviewSummary = addedSentence(changes) ?? draftChange(delta);
            } else if (reordered || formatting) {
                reviewSummary = reordered ? "reordered the draft sections" : "updated the draft formatting";
            }
        }
        const changed: Revision = {
            records: input.records, references: input.references, styles: input.styles,
            type: input.type, timestamp: input.timestamp, parentRevision: null,
            id: SnowflakeUtil.generate().toString(), messageIds: [],
            ...(meta.by ? { by: meta.by } : {}), source: meta.source,
            summary: reviewed?.summary ?? (reviewSummary || (meta.summary ?? delta)),
        };
        return display(submission, changed, current?.messageIds ?? [], reviewed);
    }, reviewed?.install);
    if (unchanged) return draft;
    let notice: ReviewChange | undefined;
    if (reviewed && reviewSummary) {
        reviewSummary = reviewed.summary;
        // Keep the combined receipt. A later text-only summary would hide file and credit changes.
        changes = undefined;
    }
    if (reviewSummary) {
        // updateDraft has already committed the new text and its Discord messages.
        notice = await saveReviewChange(submission, { by: meta.by, subject: "Draft", summary: reviewSummary }, reviewed?.thread)
            .catch(() => {console.warn("Could not save the draft change notice."); return undefined;});
    }
    runRevisionHooks(submission, draft, changes && notice ? {...meta, review: {changes, notice}} : meta);
    return draft;
}

/** Changes to the thread name, author list or resolved references do not constitute a new text edit. */
export async function refreshDraft(submission: Submission, retag?: (draft: Revision) => Promise<Revision["references"]>): Promise<void> {
    const manager = submission.getRevisionsManager();
    const ref = manager.getCurrentRevision();
    if (!ref) return;
    await manager.updateDraft(ref.id, async current => {
        if (!current) throw new Error("Cannot refresh a missing draft.");
        const references = retag ? await retag(current) : current.references;
        return display(submission, { ...current, references }, current.messageIds);
    });
}

function missingMessage(error: unknown): boolean {
    return (error as { code?: number } | null)?.code === RESTJSONErrorCodes.UnknownMessage;
}

// Only a hint for the lifetime of this submission object. Never store the preview URL with the draft.
const renderedImages = new WeakMap<Submission, { token: string; url?: string }>();

/** Catch up an existing draft on the next visit or image change, serialized with text edits.
 * A missing message is left alone. An unavailable preview can be retried on the next visit. */
export async function refreshDraftThumbnail(submission: Submission): Promise<void> {
    const manager = submission.getRevisionsManager();
    const ref = manager.getCurrentRevision();
    if (!ref || submission.imagesProcessing || submission.publishingInProgress) return;
    const rendered = renderedImages.get(submission);
    if (rendered?.token === ref.id && rendered.url === submissionPreview(submission)) return;
    await manager.updateDraft(ref.id, async (draft) => {
        if (!draft) throw new Error("Cannot refresh a missing draft.");
        const same = unchangedDraft(draft);
        const id = draft.messageIds[0];
        if (!id) return same;
        const thread = await submission.getSubmissionChannel(true);
        if (!thread || thread.id !== submission.getId() || thread.archived || thread.locked) return same;
        const message = await thread.messages.fetch({ message: id, force: true, cache: false }).catch((error) => {
            if (!missingMessage(error)) throw error;
            return null;
        });
        if (!message || message.channelId !== thread.id || message.author.id !== thread.client.user.id ||
            message.webhookId || message.embeds.length !== 1) return same;
        const embed = readEmbed(message.embeds[0]);
        if (embed.title !== "Submission Draft") return same;
        const expected = submissionPreview(submission);
        const current = embed.thumbnail?.url;
        const url = expected === current ? current : await previewChecks.image(expected);
        if (submission.isDiscarded() || submission.imagesProcessing || expected !== submissionPreview(submission)) return same;
        if (current !== url) {
            const next = EmbedBuilder.from(embed).setThumbnail(url ?? null);
            await editMessage(message, { embeds: [next], allowedMentions: { parse: [] } });
        }
        renderedImages.set(submission, { token: draft.id, url });
        return same;
    });
}

/**
 * Edit the existing message set even in archives without the new panel. Only a confirmed deletion calls for a
 * replacement. A temporary Discord failure leaves the last saved draft usable. Keep the old payloads in memory
 * just for this operation, so an interrupted multipart edit can be put back without storing copies of old text.
 */
async function display(submission: Submission, next: Revision, ids: readonly Snowflake[], reviewed?: ReviewedSettings): Promise<DraftUpdate> {
    const channel = await submission.getSubmissionChannel();
    if (!channel?.isSendable()) throw new Error("Cannot send messages in this submission channel.");
    const { embeds, row } = await RevisionEmbed.render(submission, next, reviewed);
    const existing: Message[] = [];
    for (const id of new Set(ids)) {
        try {
            const message = await channel.messages.fetch(id);
            if (message.author.id === channel.client.user.id) existing.push(message);
        } catch (error) {
            if (!missingMessage(error)) throw error;
        }
    }
    const undo: (() => Promise<unknown>)[] = [];
    const rollback = async () => {
        for (const revert of undo.reverse()) await revert().catch(error => console.error("Could not roll back a draft message:", error));
    };
    const messageIds: Snowflake[] = [];
    try {
        for (const [index, embed] of embeds.entries()) {
            const content = { embeds: [embed], components: index === embeds.length - 1 ? [row] : [], allowedMentions: { parse: [] } };
            const message = existing[index];
            if (message) {
                const before = { embeds: message.embeds, components: message.components, allowedMentions: { parse: [] } };
                try {
                    await editMessage(message, content);
                    undo.push(() => editMessage(message, before));
                    messageIds.push(message.id);
                    continue;
                } catch (error) {
                    if (!missingMessage(error)) throw error;
                }
            }
            const sent = await Notifier.send("revision", channel, { ...content, flags: [MessageFlags.SuppressNotifications] });
            undo.push(() => retireOutput(submission.getGuildHolder(), sent, "Draft edit cancelled."));
            messageIds.push(sent.id);
        }
    } catch (error) {
        await rollback();
        throw error;
    }
    return {
        draft: { ...next, messageIds },
        rollback,
        async finish() {
            renderedImages.set(submission, { token: next.id, url: embeds[0].data.thumbnail?.url });
            for (const extra of existing.slice(embeds.length)) {
                await retireOutput(submission.getGuildHolder(), extra, "See the current draft above.").catch(error => {
                    if (!missingMessage(error)) console.error("Failed to remove a surplus draft message:", error);
                });
            }
        },
    };
}

/** A one-line summary from the sections that changed, for when nobody wrote one. */
export function describeChange(before: SubmissionRecords | null, after: SubmissionRecords): string {
    if (before === null) return "first draft";
    const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
    const added: string[] = [];
    const removed: string[] = [];
    const edited: string[] = [];
    for (const key of keys) {
        const was = before[key];
        const is = after[key];
        if (was === undefined && is !== undefined) added.push(key);
        else if (was !== undefined && is === undefined) removed.push(key);
        else if (!sameRecord(was, is)) edited.push(key);
    }
    const parts: string[] = [];
    if (edited.length) parts.push(`edited ${names(edited)}`);
    if (added.length) parts.push(`added ${names(added)}`);
    if (removed.length) parts.push(`removed ${names(removed)}`);
    return parts.length ? parts.join("; ") : "no text changes";
}

function sameRecord(a: SubmissionRecord | undefined, b: SubmissionRecord | undefined): boolean {
    return JSON.stringify(a) === JSON.stringify(b);
}

function names(keys: string[]): string {
    const shown = keys.slice(0, 3).map(key => key.replaceAll("-", " "));
    return keys.length > 3 ? `${shown.join(", ")} and ${keys.length - 3} more` : shown.join(", ");
}
