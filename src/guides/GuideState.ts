import { Config, isObject, isObjectOrNull } from "../config/ConfigManager.js";

/** Raw member proposals remain on Discord. Only maintainers' accepted wording goes into the archive. */
export type GuidePost = {
    forum: string;
    thread: string;
    message?: string;
    status: "pending" | "accepted" | "rejected" | "retired";
    member: boolean;
    decidedBy?: string;
    rendered?: string;
    /** IDs requested by the guide, separate from any tags applied independently. */
    labels?: string[];
    removed?: boolean;
};

/** The guide agent's bookkeeping in bot_state.json: when it last ran, which submissions it read at which revision, and the digest's messages. */
export type GuideRunState = {
    lastRunAt: number;
    /** Submission id → the revision id it was mined at. */
    mined: Record<string, string>;
    /** Item id → the digest message that shows it. */
    digest: Record<string, { channelId: string; messageId: string; layout?: number; acceptedVersion?: number; forumURL?: string }>;
};

export const GuideBotState = {
    POSTS: new Config<Record<string, GuidePost>>("guideForumPosts", {}, isObject),
    GUIDES: new Config<GuideRunState | null>("guides", null, isObjectOrNull),
};
