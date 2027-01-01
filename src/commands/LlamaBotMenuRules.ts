import { cutText } from "../candidates/CandidateRules.js";
import type { FeedbackItem, LabelledMessage, MessageLabel } from "../submissions/SubmissionState.js";

/**
 * The pure parts of the one "LlamaBot…" message command (decision 69): which actions fit a message, and what marking a
 * message as feedback or chatter does to the feedback list (decision 72) and the message labels (decision 28).
 */

export type MenuAction = "use" | "feedback" | "chatter" | "lookup" | "translate";

export const MENU_ACTIONS: Readonly<Record<MenuAction, { label: string; description: string }>> = {
    use: { label: "Use in post", description: "Replace or add one of the post's files with this message's file" },
    feedback: { label: "Mark as feedback", description: "Put it on the post's feedback list for the authors" },
    chatter: { label: "Mark as chatter", description: "Take it off the feedback list" },
    lookup: { label: "Look up", description: "The archive entries and terms it mentions, shown only to you" },
    translate: { label: "Translate", description: "Shown only to you" },
};

/** What is known about the message and the person, for choosing the actions. */
export type MessageFacts = {
    /** The message is in a submission thread, and is not its starter message. */
    readonly inSubmission: boolean;
    readonly hasFiles: boolean;
    readonly hasText: boolean;
    readonly fileCandidatesOn: boolean;
    readonly submissionAgentOn: boolean;
    /** The person may edit the post (canEditSubmission). */
    readonly mayEdit: boolean;
    /** The person may label the message: they may edit the post, or wrote the message. */
    readonly mayLabel: boolean;
    /** The message's current label, if it has one. */
    readonly label: MessageLabel | null;
    /** Look up finds an archive entry or a dictionary term in it. */
    readonly lookupFound: boolean;
};

/** Only the actions that fit the message (decision 69), in the menu's order. */
export function menuActions(facts: MessageFacts): MenuAction[] {
    const actions: MenuAction[] = [];
    if (facts.inSubmission && facts.hasFiles && facts.fileCandidatesOn && facts.mayEdit) actions.push("use");
    if (facts.inSubmission && facts.mayLabel && facts.hasText && facts.label !== "feedback") actions.push("feedback");
    if (facts.inSubmission && facts.mayLabel && facts.label !== null && facts.label !== "chatter") actions.push("chatter");
    if (facts.lookupFound) actions.push("lookup");
    if (facts.submissionAgentOn && facts.hasText) actions.push("translate");
    return actions;
}

/** How much of the message a person's feedback item keeps. */
export const FEEDBACK_TEXT_LENGTH = 200;

/** The id of the feedback item a person made from a message: one per message. */
export function personFeedbackId(messageId: string): string {
    return `person-${messageId}`;
}

export type FeedbackState = { items: FeedbackItem[]; labels: Record<string, LabelledMessage> };

export type MarkedMessage = { id: string; authorId: string; content: string; at: number };

/**
 * The message marked as feedback by a person: labelled "feedback", and on the feedback list addressed to the authors.
 * An item already made from the message (by the agent or a person) is kept rather than doubled: a dismissed one is
 * opened again, an open or resolved one stays as it is.
 */
export function markAsFeedback(state: FeedbackState, message: MarkedMessage, by: string, now: number): FeedbackState {
    const labels = { ...state.labels, [message.id]: { label: "feedback" as const, by } };
    if (state.items.some(item => item.messageId === message.id)) {
        const items = state.items.map(item => item.messageId === message.id && item.state === "dismissed"
            ? reopened(item, by)
            : item);
        return { items, labels };
    }
    const item: FeedbackItem = {
        id: personFeedbackId(message.id),
        kind: "feedback",
        text: cutText(message.content, FEEDBACK_TEXT_LENGTH),
        authorId: message.authorId,
        messageId: message.id,
        at: now,
        addressedTo: "author",
        state: "open",
        source: "person",
        correctedBy: by,
    };
    return { items: [...state.items, item], labels };
}

function reopened(item: FeedbackItem, by: string): FeedbackItem {
    const next: FeedbackItem = { ...item, state: "open", correctedBy: by };
    delete next.resolvedAt;
    delete next.resolution;
    return next;
}

/** The message marked as chatter by a person: labelled "chatter", and its open feedback items dismissed. */
export function markAsChatter(state: FeedbackState, messageId: string, by: string): FeedbackState {
    const labels = { ...state.labels, [messageId]: { label: "chatter" as const, by } };
    const items = state.items.map(item => item.messageId === messageId && item.state === "open"
        ? { ...item, state: "dismissed" as const, correctedBy: by }
        : item);
    return { items, labels };
}
