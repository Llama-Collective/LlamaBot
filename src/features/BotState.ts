import { Config, isObjectOrNull } from "../config/ConfigManager.js";
import type { NoticeCategory } from "../notify/Notifier.js";

/**
 * Guild-level state of the bot's own features (plan §16.7), kept in `bot_state.json` beside the guild's config. The
 * file is created only once a feature writes to it, so an archive with every feature off gets no new file.
 */

/** Posts per thread and per category, this week and last (§11.7 "measure it"; the weekly digest reads it). */
export type NoticeWeek = {
    /** The ISO week, e.g. "2026-W51". */
    week: string;
    /** Posts outside the panel, per thread. */
    threads: Record<string, number>;
    /** Posts per category, everywhere. */
    categories: Partial<Record<NoticeCategory, number>>;
    /** Posts the safety cap dropped (each one a defect to fix). */
    capped: number;
};

export type NoticeCounts = { current: NoticeWeek; previous: NoticeWeek | null };

/** The archive's AI spending this month and last (decision 80). */
export type AiMonth = {
    /** "2026-12". */
    month: string;
    tokens: number;
    /** Tokens per submission id, and per job ("guides", "announcements", …) for spending outside a submission. */
    by: Record<string, number>;
};

export type AiSpend = { current: AiMonth; previous: AiMonth | null };

/** The last update announcement per entry (by submission id), so publishes within the window merge (decision 82). */
export type AnnouncementLog = Record<string, { channelId: string; messageId: string; at: number; title: string }>;

export const BotStateConfigs = {
    NOTICE_COUNTS: new Config<NoticeCounts | null>("notice_counts", null, isObjectOrNull),
    AI_SPEND: new Config<AiSpend | null>("ai_spend", null, isObjectOrNull),
    ANNOUNCEMENT_LOG: new Config<AnnouncementLog>("announcement_log", {}),
    /** The review board's weekly digest: the ISO week it was last sent for (§11.9 I). */
    REVIEW_STATE: new Config<ReviewState | null>("review_state", null, isObjectOrNull),
    /** A missing limit means no ceiling. Zero pauses new assignments. */
    EDITOR_CAPACITY: new Config<Record<string, number>>("editor_capacity", {}),
    /** Only paused editors with a previous finite limit need a value here. */
    EDITOR_RESUME_LIMIT: new Config<Record<string, number>>("editor_resume_limit", {}),
    /** Time each editor was last given a review, including work that has since closed. */
    LAST_ASSIGNED: new Config<Record<string, number>>("editor_last_assigned", {}),
    /** A source selection maps to the forum post the bot already created. No conversation text lives here. */
    CONVERSATION_THREADS: new Config<Record<string, string>>("conversation_threads", {}),
};

export type ReviewState = {
    /** Subscriber DMs and separate digest channels are delivered once per week. */
    digestWeek?: string;
    /** When the digest shares the review board, keep one current message at a stable link. */
    boardDigest?: { channelId: string; messageId: string; week: string };
};

/** "2026-W51" for the ISO week the time falls in. */
export function isoWeek(time: number): string {
    const source = new Date(time);
    const date = new Date(Date.UTC(source.getUTCFullYear(), source.getUTCMonth(), source.getUTCDate()));
    const dayNumber = date.getUTCDay() || 7; // Monday 1 … Sunday 7
    date.setUTCDate(date.getUTCDate() + 4 - dayNumber); // the Thursday of this week decides its year
    const yearStart = Date.UTC(date.getUTCFullYear(), 0, 1);
    const week = Math.ceil(((date.getTime() - yearStart) / 86_400_000 + 1) / 7);
    return `${date.getUTCFullYear()}-W${String(week).padStart(2, "0")}`;
}

/** "2026-12" for the UTC month the time falls in. */
export function utcMonth(time: number): string {
    return new Date(time).toISOString().slice(0, 7);
}
