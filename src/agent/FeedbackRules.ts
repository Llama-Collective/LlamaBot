import { cutText } from "../candidates/CandidateRules.js";
import { FEEDBACK_TEXT_LENGTH } from "../commands/LlamaBotMenuRules.js";
import type { FeedbackItem, LabelledMessage, MessageLabel } from "../submissions/SubmissionState.js";

/**
 * The pure part of the feedback list the agent keeps (decision 72; plan §11.5, §11.6.2): what one batch of the
 * agent's reading does to the list and the message labels (decision 28). A person's word always wins: a message a
 * person labelled keeps its label, and an item a person made or corrected is never changed by the agent.
 */

export type BatchMessage = { id: string; authorId: string; at: number };

/** The agent's answer for one batch, as the schema in FeedbackList.ts asks for it. */
export type BatchAnswer = {
    labels: { messageId: string; label: MessageLabel }[];
    newItems: { messageId: string; kind: "feedback" | "question"; text: string; addressedTo: string }[];
    resolved: { itemId: string; messageId: string | null; revisionId: string | null; note: string }[];
    offTopic: { fromMessageId: string; toMessageId: string; reason: string } | null;
};

export type BatchContext = {
    /** The messages the batch read, oldest first. */
    messages: readonly BatchMessage[];
    /** The post's authors and the thread's owner. */
    authorIds: readonly string[];
    /** Revisions posted since the last batch, by id. */
    revisionIds: readonly string[];
    now: number;
};

export type FeedbackListState = { items: FeedbackItem[]; labels: Record<string, LabelledMessage> };

export type BatchResult = FeedbackListState & {
    /** A run of messages worth moving out of the thread, for staff (decision 73), when there is a long one. */
    offTopic: { fromMessageId: string; toMessageId: string; reason: string; count: number } | null;
};

/** An off-topic run shorter than this is left alone: a few asides are part of any conversation. */
export const OFF_TOPIC_MIN_MESSAGES = 8;

export function agentFeedbackId(messageId: string, index: number): string {
    return `agent-${messageId}-${index}`;
}

const LABELS: readonly MessageLabel[] = ["feedback", "question", "answer", "file", "status", "chatter"];

/** The batch applied: only messages it read, only open items, only the people in the thread. */
export function applyFeedbackBatch(state: FeedbackListState, answer: BatchAnswer, context: BatchContext): BatchResult {
    const byId = new Map(context.messages.map(message => [message.id, message]));
    const labels: Record<string, LabelledMessage> = { ...state.labels };
    for (const entry of answer.labels) {
        if (!byId.has(entry.messageId) || !LABELS.includes(entry.label)) continue;
        const existing = labels[entry.messageId];
        if (existing && existing.by !== "agent") continue; // a person labelled it
        labels[entry.messageId] = { label: entry.label, by: "agent" };
    }

    const authors = new Set(context.authorIds);
    const people = new Set(context.messages.map(message => message.authorId));
    const items = [...state.items];
    const perMessage = new Map<string, number>();
    for (const entry of answer.newItems) {
        const message = byId.get(entry.messageId);
        if (!message) continue;
        // An author's own remark is not feedback to themselves; a question an author asks reviewers is.
        const addressedTo = entry.addressedTo === "author" || entry.addressedTo === "reviewers"
            ? entry.addressedTo
            : people.has(entry.addressedTo) || authors.has(entry.addressedTo) ? entry.addressedTo : null;
        if (addressedTo === null) continue;
        if (addressedTo === "author" && authors.has(message.authorId)) continue;
        if (labels[entry.messageId]?.label === "chatter" && labels[entry.messageId]?.by !== "agent") continue;
        if (items.some(item => item.messageId === entry.messageId && (item.source === "person" || item.correctedBy))) continue;
        const index = perMessage.get(entry.messageId) ?? 0;
        perMessage.set(entry.messageId, index + 1);
        const id = agentFeedbackId(entry.messageId, index);
        if (items.some(item => item.id === id)) continue;
        const text = cutText(entry.text.replace(/\s+/g, " ").trim(), FEEDBACK_TEXT_LENGTH);
        if (!text) continue;
        items.push({
            id,
            kind: entry.kind === "question" ? "question" : "feedback",
            text,
            authorId: message.authorId,
            messageId: message.id,
            at: message.at,
            addressedTo,
            state: "open",
            source: "agent",
        });
    }

    const revisions = new Set(context.revisionIds);
    for (const entry of answer.resolved) {
        const at = items.findIndex(item => item.id === entry.itemId);
        if (at < 0) continue;
        const item = items[at];
        if (item.state !== "open" || item.source === "person" || item.correctedBy) continue;
        const messageId = entry.messageId && byId.has(entry.messageId) ? entry.messageId : undefined;
        const revisionId = entry.revisionId && revisions.has(entry.revisionId) ? entry.revisionId : undefined;
        if (!messageId && !revisionId) continue; // resolved by something the batch saw, or not at all
        items[at] = {
            ...item,
            state: "resolved",
            resolvedAt: context.now,
            resolution: { ...(messageId ? { messageId } : {}), ...(revisionId ? { revisionId } : {}), note: cutText(entry.note, 200) },
        };
    }

    let offTopic: BatchResult["offTopic"] = null;
    if (answer.offTopic) {
        const from = context.messages.findIndex(message => message.id === answer.offTopic!.fromMessageId);
        const to = context.messages.findIndex(message => message.id === answer.offTopic!.toMessageId);
        const count = to - from + 1;
        if (from >= 0 && to >= from && count >= OFF_TOPIC_MIN_MESSAGES) {
            offTopic = { ...answer.offTopic, reason: cutText(answer.offTopic.reason, 200), count };
        }
    }
    return { items, labels, offTopic };
}
