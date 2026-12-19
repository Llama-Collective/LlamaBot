import { codec } from "../components/CustomIds.js";
import type { FeedbackItem } from "../submissions/SubmissionState.js";

/**
 * The feedback list's ids and display, pure (no components), so the panel section can draw it without loading the
 * components (src/agent/FeedbackView.ts). Prefix `fb-`.
 */

export type FeedbackActionArgs = { action: "resolve" | "dismiss" | "reopen"; id: string };

const ACTION_CODES = { resolve: "r", dismiss: "d", reopen: "o" } as const;

export const FeedbackIds = {
    list: codec<void | number>("fb-list", page => typeof page === "number" ? [String(page)] : [],
        args => args.length === 0 ? undefined : /^\d{1,6}$/.test(args[0]) ? Number(args[0]) : null),
    action: codec<FeedbackActionArgs>("fb-a",
        value => [ACTION_CODES[value.action], value.id],
        args => {
            const action = (Object.keys(ACTION_CODES) as FeedbackActionArgs["action"][]).find(name => ACTION_CODES[name] === args[0]);
            return action && args[1] ? { action, id: args[1] } : null;
        }),
} as const;

/** Leave the fifth action row for paging, so even older items can be corrected or reopened. */
export const FEEDBACK_PAGE = 4;

export function visibleFeedback(items: readonly FeedbackItem[], agent: boolean, reports: boolean, manual = false): FeedbackItem[] {
    return items.filter(item => item.report ? reports : agent || (manual && item.source === "person"));
}

export function ageText(at: number, now: number): string {
    const days = Math.floor((now - at) / 86_400_000);
    if (days >= 1) return `${days} day${days === 1 ? "" : "s"}`;
    const hours = Math.floor((now - at) / 3_600_000);
    return hours >= 1 ? `${hours} hour${hours === 1 ? "" : "s"}` : "just now";
}

/** "Carol asked what happens when the chest is full · 6 days", for the panel and the list. */
export function itemLine(item: FeedbackItem, now: number): string {
    const what = item.report ? "reported a problem" : item.kind === "question" ? "asked" : "said";
    const to = item.addressedTo === "author" ? "" : item.addressedTo === "reviewers" ? " (to reviewers)" : ` (to <@${item.addressedTo}>)`;
    const state = item.state === "open" ? `${ageText(item.at, now)}${item.kind === "question" ? ", unanswered" : ""}` : item.state;
    return `<@${item.authorId}> ${what}${to}: ${item.text} · ${state}`;
}

/** Open items first (oldest first), then the settled ones (newest first). */
export function listOrder(items: readonly FeedbackItem[]): FeedbackItem[] {
    const open = items.filter(item => item.state === "open").sort((a, b) => a.at - b.at);
    const settled = items.filter(item => item.state !== "open").sort((a, b) => (b.resolvedAt ?? b.at) - (a.resolvedAt ?? a.at));
    return [...open, ...settled];
}

/** The item after a person's correction. */
export function correctItem(item: FeedbackItem, action: FeedbackActionArgs["action"], by: string, now: number): FeedbackItem {
    if (action === "reopen") {
        const next: FeedbackItem = { ...item, state: "open", correctedBy: by };
        delete next.resolvedAt;
        delete next.resolution;
        return next;
    }
    return {
        ...item,
        state: action === "resolve" ? "resolved" : "dismissed",
        resolvedAt: now,
        resolution: { note: action === "resolve" ? "marked resolved" : "not feedback" },
        correctedBy: by,
    };
}

