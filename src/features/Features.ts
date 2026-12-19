import { CREA_FEATURES, enabledCreaFeatures, isCreaFeature, type CreaFeature } from "../crea/CreaFeatures.js";
import { GuildConfigs } from "../config/GuildConfigs.js";
import type { Config } from "../config/ConfigManager.js";

/**
 * Every per-archive feature flag (plans/CREA_LLAMABOT_DEVICE_TESTING_2026-12-17.md §16.7, decision 103). Each is off
 * until an archive's admins turn it on, so an archive that turns nothing on sees the bot it always had. The Crea flags
 * stay stored in `creaFeatures` (src/crea/CreaFeatures.ts); the bot's own are stored in `botFeatures`. A stored name
 * that is not listed is ignored and kept on disk.
 */
export const BOT_FEATURES = {
    /** §11.7: posts routed per category (status by DM, thanks silent, chat only on @mention). */
    quietBot: "Keep the bot quiet: tell people by DM, answer chat only when mentioned",
    /** §11.3: the panel's next-step line, Edit post menu, View post, Since you looked and reviewers. */
    panel: "The submission panel: what happens next, Edit post, View post, Since you looked, reviewers",
    /** §11.6.3: files and images posted in a thread captured silently as candidates in the panel. */
    fileCandidates: "Capture files posted in submission threads as candidates in the panel",
    /** Decision 69: the one "LlamaBot…" message command. */
    messageMenu: "The LlamaBot… message menu: use in post, mark as feedback, look up, translate",
    /** §11.5: LlamaBot's submission agent (checklist, AI edits, typed requests, feedback list, pre-review). */
    submissionAgent: "The submission agent: AI-filled checklist, AI edits, typed requests, feedback list, pre-review",
    /** §11.6.2: whose turn it is, the staff review board, /review queue and the weekly digest. */
    reviewBoard: "The staff review board, /review queue and the weekly digest",
    editorAssignments: "Assign by workload, claim and hand off reviews, and set personal capacity",
    conversationSubmissions: "Create drafts from discussions or import a legacy archive with an editor",
    staffAssistant: "Let staff request tools and manage active jobs by mentioning LlamaBot anywhere in this server",
    /** §11.8: update announcements and commit messages drafted by AI, confirmed at publish. */
    aiAnnouncements: "Draft update announcements with AI, confirmed by the person publishing",
    /** §11.9: relations, version ranges, saved figures, link checks, alt text and tidiness on the board. */
    archiveHealth: "Archive health: relations, version ranges, saved figures, link checks, alt text, tidiness",
    /** §5.4–5.5: testing guides made of items, proposed by the guide agent and reviewed in a digest. */
    testingGuides: "Testing guides: items proposed from accepted submissions, reviewed in a weekly digest",
} as const;

export type BotFeature = keyof typeof BOT_FEATURES;

export type Feature = CreaFeature | BotFeature;

/** What a feature needs on first: its output lives in another feature's place (the panel, the board). */
export const FEATURE_NEEDS: Readonly<Partial<Record<BotFeature, readonly Feature[]>>> = {
    fileCandidates: ["panel"],
    submissionAgent: ["panel"],
    archiveHealth: ["reviewBoard"],
    editorAssignments: ["panel", "reviewBoard"],
};

export function isBotFeature(name: string): name is BotFeature {
    return Object.prototype.hasOwnProperty.call(BOT_FEATURES, name);
}

export function isFeature(name: string): name is Feature {
    return isCreaFeature(name) || isBotFeature(name);
}

/** What a feature does, in one line. */
export function featureDescription(feature: Feature): string {
    return isCreaFeature(feature) ? CREA_FEATURES[feature] : BOT_FEATURES[feature];
}

/** Where a feature's name is stored. */
export function featureConfig(feature: Feature): Config<string[]> {
    return isCreaFeature(feature) ? GuildConfigs.CREA_FEATURES : GuildConfigs.BOT_FEATURES;
}

/** The enabled bot features among stored names, in the order they are listed above. */
export function enabledBotFeatures(stored: readonly string[]): BotFeature[] {
    const set = new Set(stored);
    return (Object.keys(BOT_FEATURES) as BotFeature[]).filter(feature => set.has(feature));
}

/** Every feature, Crea's first, in the order they are listed. */
export function allFeatures(): Feature[] {
    return [...(Object.keys(CREA_FEATURES) as CreaFeature[]), ...(Object.keys(BOT_FEATURES) as BotFeature[])];
}

/** What reads a guild's stored features. */
export interface FeatureStore {
    getConfig<T>(config: Config<T>): T;
}

/** Whether the guild has turned the feature on. */
export function featureOn(store: FeatureStore, feature: Feature): boolean {
    if (isCreaFeature(feature)) return enabledCreaFeatures(store.getConfig(GuildConfigs.CREA_FEATURES)).includes(feature);
    return enabledBotFeatures(store.getConfig(GuildConfigs.BOT_FEATURES)).includes(feature);
}

/** Whether the feature is on in this guild (anything with a ConfigManager: a GuildHolder). */
export function isFeatureOn(holder: { getConfigManager(): FeatureStore }, feature: Feature): boolean {
    return featureOn(holder.getConfigManager(), feature);
}

/** The features this one needs that are off, empty when it may be turned on. */
export function missingNeeds(store: FeatureStore, feature: Feature): Feature[] {
    if (!isBotFeature(feature)) return [];
    return (FEATURE_NEEDS[feature] ?? []).filter(need => !featureOn(store, need));
}

/** The features that need this one and are on, empty when it may be turned off. */
export function dependents(store: FeatureStore, feature: Feature): BotFeature[] {
    return (Object.keys(FEATURE_NEEDS) as BotFeature[]).filter(other => (FEATURE_NEEDS[other] ?? []).includes(feature) && featureOn(store, other));
}
