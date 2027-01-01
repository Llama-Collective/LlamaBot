import type { Snowflake } from "discord.js";

/**
 * Testing guides (plan §5.4–5.5, decisions 24, 25, 89–92; flag testingGuides): a separate system, made of items rather
 * than prose. The agent mines observations from accepted submissions and proposes items; only people accept them, and
 * only accepted items appear in the guide. Git tracks the charter, accepted checks and their cited observations.
 * Other observations and decisions live in the guild's private review file.
 */

export const GUIDE_KINDS = ["test-set", "procedure", "check", "pitfall", "limit"] as const;
export type GuideItemKind = typeof GUIDE_KINDS[number];
export const GUIDE_STRENGTHS = ["must", "should", "consider"] as const;
export type GuideStrength = typeof GUIDE_STRENGTHS[number];
export type GuideItemStatus = "candidate" | "proposed" | "accepted" | "rejected" | "retired";

/** Older files contain only category. A missing or malformed code never broadens a rule. */
export type GuideScope = ({ guild: true; category?: never } | { category: string; guild?: never }) &
    { tags?: string[]; version?: string };

/** Used in filters and form values, never as an archive channel code. */
export const WHOLE_SERVER = "*";
export const scopeKey = (scope: GuideScope) => scope.guild ? WHOLE_SERVER : scope.category;
export const scopeLabel = (scope: GuideScope) => scope.guild ? "Whole server" : scope.category;

/** A draft without a chosen category only gets server-wide checks. */
export function appliesTo(scope: GuideScope, category?: string): boolean {
    return scope.guild === true || (!!category && scope.category?.toUpperCase() === category.toUpperCase());
}

export function scopesOverlap(a: GuideScope, b: GuideScope): boolean {
    return a.guild === true || b.guild === true || appliesTo(a, b.category);
}

/** Keep tag and version restrictions when a maintainer changes where a rule applies. */
export function guideScope(code: string, prior?: GuideScope): GuideScope {
    const limits = { ...(prior?.tags && { tags: prior.tags }), ...(prior?.version && { version: prior.version }) };
    return code === WHOLE_SERVER ? { guild: true, ...limits } : { category: code, ...limits };
}

export const kindLabels: Record<GuideItemKind, string> = {
    "test-set": "Test set", procedure: "Procedure", check: "Check", pitfall: "Pitfall", limit: "Crea limit",
};
export const strengthLabels: Record<GuideStrength, string> = {
    must: "Must", should: "Should", consider: "Consider",
};
export const strengthHelp: Record<GuideStrength, string> = {
    must: "Essential check", should: "Recommended in most cases", consider: "Useful when it applies",
};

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
    /** Applicability is independent of which category supplied the evidence. */
    scope: GuideScope;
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

/** The complete in-memory record for an archive, including unpublished reviews. */
export type GuideFiles = {
    items: GuideItem[];
    observations: GuideObservation[];
    charter: string;
};

/** The default charter (decision 90: no evidence minimum; maintainers judge each item). */
export const DEFAULT_CHARTER = [
    "What belongs in this archive's testing guides:",
    "- checks, procedures, test sets, pitfalls and limits that help people test submissions across this server or in a specific category;",
    "- no aesthetic preferences;",
    "- no workarounds for a single Minecraft version;",
    "- never name individuals.",
    "There is no minimum of evidence: maintainers judge each item.",
].join("\n");

/** One shared allowance for server-wide suggestions and one for each specific category. */
export const PROPOSALS_PER_SCOPE = 3;

/** An unreviewed proposal returns to the candidates after this long. */
export const PROPOSAL_LIFETIME_MS = 28 * 24 * 60 * 60 * 1000;

/** The guide agent runs at most this often per archive. */
export const GUIDE_RUN_INTERVAL_MS = 7 * 24 * 60 * 60 * 1000;
