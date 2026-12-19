import { Snowflake } from "discord.js";
import { Config, isArrayOrNull, isObjectOrNull, isOneOf } from "../config/ConfigManager.js";
import { Image } from "./Image.js";
import { SubmissionStatus } from "./SubmissionStatus.js";
import { Tag } from "./Tag.js";
import { RevisionReference } from "./Revision.js";
import { Attachment } from "./Attachment.js";
import { Author, DiscordAuthor } from "./Author.js";
import { DiscordPostReference } from "../archive/ArchiveEntry.js";
import { Reference } from "../utils/ReferenceUtils.js";
import type { CreaRecordState, FindingNotice } from "../crea/CreaRecord.js";
import type { CreaPublishChoice } from "../crea/CreaPublish.js";
import type { AgentState, AnnouncementDraft, Candidate, ConversationSource, EditorChange, EntryRelation, FeedbackItem, LabelledMessage, LastLooked, PendingChange, ReviewChange, StaffSuggestion } from "./SubmissionState.js";

export const SubmissionConfigs = {
    /**
     * Name of the submission
     */
    NAME: new Config<string>("name", ""),
    CONVERSATION: new Config<ConversationSource | null>("conversation_source", null, isObjectOrNull),

    /**
     * Authors of the submission
     */
    AUTHORS: new Config<Author[] | null>("authors", null, isArrayOrNull),

  
    AUTHORS_REFERENCES: new Config<Reference[]>("authors_references", []),

    /**
     * Submission status
     */
    STATUS: new Config("status", SubmissionStatus.NEW, isOneOf(Object.values(SubmissionStatus))),

    /**
     * Prevents republishing the submission
     */
    IS_LOCKED: new Config<boolean>("is_locked", false),

    /**
     * Reason republishing is locked
     */
    LOCK_REASON: new Config<string>("lock_reason", ""),

    /**
     * Is holded
     */
    ON_HOLD: new Config<boolean>("on_holded", false),

    /**
     * The submission's public testing record on Crea (M4): its unlisted id and the last summary read from Crea, or
     * null before anyone tested it.
     */
    CREA_RECORD: new Config<CreaRecordState | null>("crea_record", null, isObjectOrNull),
    /** Fingerprints of public findings already announced in this thread. */
    CREA_FINDINGS_SEEN: new Config<string[] | null>("crea_findings_seen", null, isArrayOrNull),
    /** Pointers to our own recent public notices. No tool output or conversations. */
    CREA_FINDING_NOTICES: new Config<Record<string, FindingNotice>>("crea_finding_notices", {}),
    /** Discord pictures for testers, local to this submission. Kept out of grants, archive posts and attachments. */
    CREA_AVATARS: new Config<Record<Snowflake, string>>("crea_avatars", {}),
    /** The editor's confirmation of the published Crea copy (M5.2): the timelines it leaves out, and who confirmed. */
    CREA_PUBLISH: new Config<CreaPublishChoice | null>("crea_publish", null, isObjectOrNull),

    /**
     * Hold reason
     */
    HOLD_REASON: new Config<string>("hold_reason", ""),

    /**
     * Retraction reason
     */
    RETRACTION_REASON: new Config<string>("retraction_reason", ""),

    /**
     * Rejection reason
     */
    REJECTION_REASON: new Config<string>("rejection_reason", ""),

    /**
     * ID of the submission thread.
     */
    SUBMISSION_THREAD_ID: new Config<Snowflake>("submission_channel_id", ""),

    /**
     * URL of the submission thread.
     */
    SUBMISSION_THREAD_URL: new Config<string>("submission_thread_url", ""),

    /**
     * ID of the channel where the submission will be archived.
     */
    ARCHIVE_CHANNEL_ID: new Config<Snowflake>("archive_channel_id", ""),
   
    /**
     * Tags associated with the submission.
     */
    TAGS: new Config<Tag[] | null>("tags", null, isArrayOrNull),

    /**
     * Submission images
     */
    IMAGES: new Config<Image[] | null>("images", null, isArrayOrNull),

    /**
     * Submission attachments
     */
    ATTACHMENTS: new Config<Attachment[] | null>("attachments", null, isArrayOrNull),

    /**
     * Current draft. Older submissions can have several references.
     */
    REVISIONS: new Config<RevisionReference[]>("revisions", []),

    /**
     * Status message ID. Used to update the status message in the submission thread.
     */
    STATUS_MESSAGE_ID: new Config<Snowflake>("status_message_id", ""),

    /**
     * Endorers of the submission.
     */
    ENDORSERS: new Config<DiscordAuthor[]>("endorsers", []),

    /**
     * Post
     */
    POST: new Config<DiscordPostReference | null>("post", null, isObjectOrNull),

    /**
     * Reserved code
     */
    RESERVED_CODES: new Config<string[]>("reserved_codes", []),

    /**
     * Past post thread IDs
     */
    PAST_POST_THREAD_IDS: new Config<Snowflake[]>("past_post_thread_ids", []),

    // ----- The bot's own features (plan §16.7). All new and optional; Crea reads none of them. -----

    /** The short line that names the one person who must act, when their DMs are closed (quietBot); deleted once the state moves on. */
    ACTION_LINE: new Config<{ messageId: Snowflake; userId: Snowflake; state: string; category?: "status" | "assignment" } | null>("action_line", null, isObjectOrNull),

    /** Files posted in the thread, kept as candidates (fileCandidates). */
    CANDIDATES: new Config<Candidate[]>("candidates", []),
    /** Bounded summaries only. The normal attachment reader records full metadata on selection. */
    STARTER_ZIPS: new Config<Record<string, { name: string; summary: string }>>("starter_zips", {}),

    /** The feedback list (submissionAgent, decision 72). */
    FEEDBACK: new Config<FeedbackItem[]>("feedback", []),

    /** Changes waiting for someone to confirm them in the panel (submissionAgent, decision 68). */
    PENDING_CHANGES: new Config<PendingChange[]>("pending_changes", []),

    /** Labels of thread messages, by message id (decision 28). */
    MESSAGE_LABELS: new Config<Record<Snowflake, LabelledMessage>>("message_labels", {}),

    /** The last thread message the agent has read for the feedback list. */
    LABELLED_UNTIL: new Config<Snowflake>("labelled_until", ""),

    /** When each person last looked at the submission (panel). */
    LAST_LOOKED: new Config<LastLooked>("last_looked", {}),
    REVIEW_CHANGE: new Config<ReviewChange | null>("review_change", null, isObjectOrNull),

    /** The submission agent's bookkeeping. */
    AGENT: new Config<AgentState | null>("agent", null, isObjectOrNull),

    /** An editor quietened this thread (quietBot: only the panel and DMs remain). */
    QUIET: new Config<boolean>("quiet", false),

    /** Suggestions to staff about this submission, shown on the review board. */
    STAFF_SUGGESTIONS: new Config<StaffSuggestion[]>("staff_suggestions", []),
    /** Relations to other entries an editor confirmed (archiveHealth), written to the entry at publish. */
    RELATIONS: new Config<EntryRelation[]>("relations", []),
    /** Legacy AI drafts, ignored and cleared when an author saves image descriptions. */
    ALT_DRAFTS: new Config<Record<string, { hash: string; text: string }>>("alt_drafts", {}),

    /** The announcement drafted for the next publish (aiAnnouncements). */
    ANNOUNCEMENT: new Config<AnnouncementDraft | null>("announcement", null, isObjectOrNull),

    /** The editor assigned by rotation, shown in the panel (quietBot tells them by DM instead of a ping). */
    ASSIGNED_EDITOR: new Config<Snowflake>("assigned_editor", ""),
    EDITOR_HISTORY: new Config<EditorChange[]>("editor_history", []),
}
