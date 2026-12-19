import type { Snowflake } from "discord.js";
import type { Author } from "./Author.js";
import type { Tag } from "./Tag.js";
import type { StyleInfo, SubmissionRecords } from "../utils/MarkdownUtils.js";

/**
 * What a submission keeps for the bot's own features (plans/CREA_LLAMABOT_DEVICE_TESTING_2026-12-17.md §16.7). Every
 * key is new and optional: a submission saved before these features loads with the defaults, and Crea reads none of
 * them. Each feature writes only its own keys.
 */

/** How a revision came to be (stored in the revision file; absent on revisions made before §16.7). */
export type RevisionSource = "extraction" | "manual" | "ai-edit" | "trivial" | "adopt" | "restore";

/** The human responsible for the checklist and the source of a bot-created submission. This grants no permissions. */
export type ConversationSource = {
    requestedBy: Snowflake;
    requestId: Snowflake;
    channelId: Snowflake;
    messages: Snowflake[];
    evidence: Snowflake[];
    contributors: Snowflake[];
    /** The people who shared the design, offered for manual credit confirmation. */
    candidates: Snowflake[];
    /** Starter file name to the person who uploaded the original. */
    uploads: { name: string; by: Snowflake; messageId: Snowflake }[];
};

/**
 * The thread's line for recent revisions (decision 65). A later revision by the same person within the merge window
 * edits this line instead of posting another.
 */
export type RevisionLine = {
    messageId: Snowflake;
    /** Who the line is about; null when the bot made the revisions on its own (the first draft, trivial fixes). */
    by: Snowflake | null;
    /** The revisions the line covers, oldest first. */
    revisionIds: Snowflake[];
    /** A separate, automatic correction to this person’s text is included in the range. */
    includesFix?: boolean;
    /** When it was last written. */
    at: number;
    text: string;
};

export type CandidateKind = "schematic" | "world" | "crea" | "zip" | "image" | "video" | "other";

/** How a posted file relates to the post's current one (§11.6.3), as far as anyone knows. */
export type CandidateRelation = "unknown" | "update" | "fix" | "variant" | "unrelated";

export type CandidateState = "open" | "adopted" | "dismissed";

/** A file or image posted in the thread without the bot, kept as a candidate for the post (decisions 30, 70, 71). */
export type Candidate = {
    /** Stable: the message's id and the attachment's id (or the URL's position in the message). */
    id: string;
    messageId: Snowflake;
    authorId: Snowflake;
    authorName: string;
    at: number;
    name: string;
    url: string;
    contentType: string;
    size?: number;
    kind: CandidateKind;
    /** Posted by someone who may edit the post; otherwise it is a suggestion (decision 71). */
    fromEditor: boolean;
    /** The text it was posted with, cut short. */
    note: string;
    relation: CandidateRelation;
    /** What the agent or the file reader found it changes, one line. */
    summary?: string;
    state: CandidateState;
    decidedBy?: Snowflake;
    decidedAt?: number;
    /** The revision that adopted it. */
    revisionId?: Snowflake;
    /** The attachment or image it replaced when adopted (decision 70: Replace by default). */
    replaced?: string;
};

export type FeedbackKind = "feedback" | "question";

export type FeedbackState = "open" | "resolved" | "dismissed";

/** One item of the submission's feedback list (decision 72; stable ids and resolutions for the guides, §5.4). */
export type FeedbackItem = {
    id: string;
    kind: FeedbackKind;
    /** A short paraphrase of what was asked. */
    text: string;
    /** Who raised it, and in which message. */
    authorId: Snowflake;
    messageId: Snowflake;
    at: number;
    /** Whose turn it is: the post's authors, the reviewers, or one person. */
    addressedTo: "author" | "reviewers" | Snowflake;
    state: FeedbackState;
    resolvedAt?: number;
    /** What resolved it: a revision, a reply, an adopted candidate. */
    resolution?: { revisionId?: Snowflake; messageId?: Snowflake; candidateId?: string; note?: string };
    /** Who wrote it down: the agent, or a person. */
    source: "agent" | "person";
    /** Raised from a published archive post by a reader. */
    report?: boolean;
    /** The last person who corrected it (anyone involved may, decision 72). */
    correctedBy?: Snowflake;
};

/** What a thread message is about (decision 28), as the agent or a person labelled it. */
export type MessageLabel = "feedback" | "question" | "answer" | "file" | "status" | "chatter";

export type LabelledMessage = { label: MessageLabel; by: "agent" | Snowflake };

/** A change proposed to someone, waiting for them in the panel (decisions 68, 78). */
export type PendingChange = {
    id: string;
    /** Who confirms it. */
    forUser: Snowflake;
    /** A person's id, or "agent" when the agent proposed it on its own. */
    requestedBy: Snowflake | "agent";
    at: number;
    /** One line saying what it does. */
    summary: string;
    /** The message that asked for it, when someone typed the request. */
    sourceMessageId?: Snowflake;
} & PendingPayload;

export type PendingPayload =
    /** The checklist filled by the agent from what the author posted (decision 78). Each part is optional. */
    | { kind: "checklist"; authors?: Author[]; archiveChannelId?: Snowflake; tags?: Tag[]; imageIds?: string[]; attachmentIds?: string[]; reasons: Record<string, string> }
    /** A new revision of the post's text. */
    | { kind: "edit"; baseRevisionId: Snowflake | null; records: SubmissionRecords; styles: Record<string, StyleInfo>; source: RevisionSource }
    | { kind: "authors"; add: Author[]; remove: string[] }
    | { kind: "tags"; add: string[]; remove: string[] }
    | { kind: "channel"; archiveChannelId: Snowflake }
    /** A candidate adopted into the post, replacing a file or added beside them. */
    | { kind: "adopt"; candidateId: string; replace: string | null }
    | { kind: "alt"; imageId: string; alt: string };

/** When each person last looked at the submission (their last panel visit or message), for "since you last looked". */
export type LastLooked = Record<Snowflake, { at: number; revisionId: Snowflake | null }>;

/** A staff-visible handoff record. Older submissions can have an assigned editor without any history. */
export type EditorChange = {
    at: number;
    by: Snowflake | "bot";
    from: Snowflake | null;
    to: Snowflake | null;
    action: "automatic" | "claim" | "assign" | "handoff" | "release" | "ineligible" | "closed";
    note?: string;
};

/** The submission agent's own bookkeeping (§11.5). */
export type AgentState = {
    /** Tokens spent on this submission. */
    tokens: number;
    /** When the checklist was proposed. */
    checklistAt?: number;
    /** The revision the last pre-review read, and its findings, one per line. */
    reviewedRevisionId?: Snowflake;
    review?: string[];
    reviewAt?: number;
    /** When the thread's messages were last read for the feedback list. */
    feedbackAt?: number;
};

/** Something the agent suggests to staff about this submission, shown on the review board (decisions 73, 81, 85). */
export type StaffSuggestion = {
    id: string;
    kind: "tag" | "move" | "relation";
    /** One line for the board. */
    text: string;
    /** What it rests on, for the person deciding. */
    evidence: string;
    at: number;
    state: "open" | "accepted" | "rejected";
    decidedBy?: Snowflake;
    /** What accepting it does. */
    payload: { tag?: string; remove?: string; fromMessageId?: Snowflake; toMessageId?: Snowflake; relation?: string; code?: string; revisionId?: Snowflake };
};

/** How an archived entry relates to another (plan §11.9 B, decision 85), as an editor confirmed it. */
export type EntryRelationKind = "supersedes" | "superseded-by" | "variant-of" | "derived-from" | "uses-component-from";

export type EntryRelation = { kind: EntryRelationKind; code: string; confirmedBy: Snowflake; at: number };

/** The announcement drafted for the next publish (decision 32), and what it was drafted from. */
export type AnnouncementDraft = {
    /** A digest of the changes it describes: a draft for other changes is stale. */
    basis: string;
    title: string;
    body: string;
    size: "major" | "minor" | "trivial";
    at: number;
};
