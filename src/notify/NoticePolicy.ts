import { isFeatureOn } from "../features/Features.js";
import { BotStateConfigs, isoWeek, type NoticeCounts, type NoticeWeek } from "../features/BotState.js";
import type { GuildHolder } from "../GuildHolder.js";
import type { NoticeCategory } from "./Notifier.js";

/**
 * Where the bot's unprompted posts go once an archive turns quietBot on (plan §16.7, §11.2 rule 0, decision 31). Each
 * caller that posts asks `routeNotice` first and posts only on "post"; with quietBot off everything is "post", as
 * before. Categories the quiet bot never posts (status, assignment, activity, comments, thanks) are handled by their
 * callers: the panel shows them and the one person who must act is told by DM.
 */

export type NoticeRoute = "post" | "drop";

/** Posted as before, even in a quiet archive (decisions 65, 67, 75, 113; the archive's own channels and moderation). */
const ALWAYS: ReadonlySet<NoticeCategory> = new Set<NoticeCategory>([
    "panel", "subscribers", "autolookup", "crea", "publish", "archive-log", "upload", "moderation", "dictionary",
    "command-output", "import", "move-convo", "chat", "revision", "digest", "upload-prompt", "review-change", "review-hold", "crea-finding",
]);

/** Never posted in a quiet archive: the panel and DMs carry them. */
const NEVER: ReadonlySet<NoticeCategory> = new Set<NoticeCategory>(["status", "assignment", "activity", "comments", "thanks"]);

/** Kept even in a thread an editor quietened: the panel and the exceptions the owner asked for stay, nothing else. */
const IN_QUIET_THREAD: ReadonlySet<NoticeCategory> = new Set<NoticeCategory>(["panel", "publish", "archive-log", "moderation", "move-convo"]);

/** A saved edit must stay visible even when temporary upload questions have used the day's allowance. */
const UNCAPPED: ReadonlySet<NoticeCategory> = new Set<NoticeCategory>(["panel", "subscribers", "autolookup", "publish", "archive-log", "moderation", "move-convo", "import", "digest", "review-change", "review-hold", "crea-finding"]);

/** At most this many capped posts per thread per day; more is a defect (logged), not normal behaviour (§11.7). */
export const THREAD_DAILY_CAP = 3;

const today = new Map<string, { day: string; count: number }>();

/**
 * Whether to post. `threadId` is where it would go (a thread, a channel; absent for DMs and webhooks elsewhere);
 * `quietThread` is true when an editor quietened that thread. Records the post in the week's counts when it is made.
 */
export function routeNotice(holder: GuildHolder, category: NoticeCategory, threadId?: string, quietThread = false): NoticeRoute {
    if (!isFeatureOn(holder, "quietBot")) return "post";
    if (NEVER.has(category)) return "drop";
    if (quietThread && !IN_QUIET_THREAD.has(category)) return "drop";
    if (!ALWAYS.has(category)) return "drop";
    if (threadId && !UNCAPPED.has(category)) {
        const key = `${holder.getGuildId()}:${threadId}`;
        const day = new Date().toISOString().slice(0, 10);
        const seen = today.get(key);
        const count = seen && seen.day === day ? seen.count : 0;
        if (count >= THREAD_DAILY_CAP) {
            if (category !== "upload-prompt") console.error(`Quiet bot: dropped a "${category}" post in thread ${threadId}: the thread had ${count} posts today (cap ${THREAD_DAILY_CAP}). This is a defect to fix.`);
            countNotice(holder, category, threadId, true);
            return "drop";
        }
        today.set(key, { day, count: count + 1 });
    }
    countNotice(holder, category, threadId, false);
    return "post";
}

/** Adds one post (or one capped post) to the archive's counts for this week. */
export function countNotice(holder: GuildHolder, category: NoticeCategory, threadId: string | undefined, capped: boolean, now = Date.now()): void {
    const state = holder.getBotState();
    const week = isoWeek(now);
    const stored = state.getConfig(BotStateConfigs.NOTICE_COUNTS);
    const counts: NoticeCounts = stored && stored.current.week === week
        ? stored
        : { current: emptyWeek(week), previous: stored ? stored.current : null };
    if (capped) counts.current.capped += 1;
    else {
        counts.current.categories[category] = (counts.current.categories[category] ?? 0) + 1;
        if (threadId && category !== "panel") counts.current.threads[threadId] = (counts.current.threads[threadId] ?? 0) + 1;
    }
    state.setConfig(BotStateConfigs.NOTICE_COUNTS, counts);
}

function emptyWeek(week: string): NoticeWeek {
    return { week, threads: {}, categories: {}, capped: 0 };
}
