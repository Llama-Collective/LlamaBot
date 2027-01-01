import type { Snowflake } from "discord.js";

/**
 * Testing guides (plan §5.4–5.5, decisions 24, 25, 89–92; flag testingGuides): a separate system, made of items rather
 * than prose. The agent mines observations from accepted submissions and proposes items; only people accept them, and
 * only accepted items appear in the guide. Items, observations and the charter are files in the archive repository
 * (`guides/`), so Git keeps their history; a guide release is a commit.
 */

export const GUIDE_KINDS = ["test-set", "procedure", "check", "pitfall", "limit"] as const;
export type GuideItemKind = typeof GUIDE_KINDS[number];
export const GUIDE_STRENGTHS = ["must", "should", "consider"] as const;
export type GuideStrength = typeof GUIDE_STRENGTHS[number];
export type GuideItemStatus = "candidate" | "proposed" | "accepted" | "rejected" | "retired";

export type GuideHistoryEntry = {
    at: number;
    /** A person's id, or "agent". */
    by: Snowflake | "agent";
    action: "proposed" | "accepted" | "edited" | "rejected" | "retired" | "expired" | "locked" | "unlocked" | "added";
    note?: string;
};

export type GuideItem = {
    id: string;
    kind: GuideItemKind;
    text: string;
    strength: GuideStrength;
    /** The archive channel code it is for (the guide's category), and optionally tags and a version. */
    scope: { category: string; tags?: string[]; version?: string };
    rationale: string;
    /** Observation ids it rests on. */
    evidence: string[];
    status: GuideItemStatus;
    /** Why it was rejected or retired. */
    reason?: string;
    /** Locked items are never changed by the agent; it may only flag new evidence against them (§5.5.4). */
    locked?: boolean;
    /** When an unreviewed proposal goes back to being a candidate (§5.5.5). */
    expiresAt?: number;
    /** For a re-proposal of a rejected item: what is new (§5.5.4). */
    newEvidence?: string;
    /** A conflict alerts maintainers. It cannot replace or retire the accepted item it references. */
    conflictWith?: string;
    history: GuideHistoryEntry[];
};

/** Something that happened in an accepted submission's record, with what it rests on (§5.5.2 step 1). */
export type GuideObservation = {
    id: string;
    at: number;
    category: string;
    submissionId: Snowflake;
    text: string;
    /** Record ids the observation cites; each is checked to exist before it is kept. */
    cites: { feedbackId?: string; revisionId?: Snowflake; timeline?: number; reviewId?: string; postCode?: string; section?: string }[];
};

/** The guides of one archive as stored in its repository. */
export type GuideFiles = {
    items: GuideItem[];
    observations: GuideObservation[];
    charter: string;
};

/** The default charter (decision 90: no evidence minimum; maintainers judge each item). */
export const DEFAULT_CHARTER = [
    "What belongs in this archive's testing guides:",
    "- checks, procedures, test sets, pitfalls and limits that help someone test a submission of this category;",
    "- no aesthetic preferences;",
    "- no workarounds for a single Minecraft version;",
    "- never name individuals.",
    "There is no minimum of evidence: maintainers judge each item.",
].join("\n");

/** At most this many proposals per category per week (decision 91). */
export const PROPOSALS_PER_CATEGORY = 3;

/** An unreviewed proposal returns to the candidates after this long. */
export const PROPOSAL_LIFETIME_MS = 28 * 24 * 60 * 60 * 1000;

/** The guide agent runs at most this often per archive. */
export const GUIDE_RUN_INTERVAL_MS = 7 * 24 * 60 * 60 * 1000;
