import { Config, isObjectOrNull } from "../config/ConfigManager.js";

/** The guide agent's bookkeeping in bot_state.json: when it last ran, which submissions it read at which revision, and the digest's messages. */
export type GuideRunState = {
    lastRunAt: number;
    /** Submission id → the revision id it was mined at. */
    mined: Record<string, string>;
    /** Item id → the digest message that shows it. */
    digest: Record<string, { channelId: string; messageId: string; layout?: number; acceptedVersion?: number }>;
};

export const GuideBotState = {
    GUIDES: new Config<GuideRunState | null>("guides", null, isObjectOrNull),
};
