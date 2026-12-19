import { GuildConfigs } from "../config/GuildConfigs.js";
import { BotStateConfigs, utcMonth, type AiSpend } from "../features/BotState.js";
import type { GuildHolder } from "../GuildHolder.js";

/**
 * The archive's monthly AI budget (decision 80): one budget held by the owner, capped per archive in tokens
 * (`agentMonthlyTokens`). Every model call of the bot's own features is recorded here; past the cap the features fall
 * back to their manual paths (§11.9 H). A submission also has a share of its own, so one busy thread cannot spend the
 * archive's month.
 */

/** At most this many tokens on one submission (all its jobs together). */
export const SUBMISSION_TOKEN_CAP = 250_000;

type Reservation = { key: string; estimate: number };
const pending = new WeakMap<GuildHolder, Set<Reservation>>();

function spendOf(holder: GuildHolder, now: number): AiSpend {
    const month = utcMonth(now);
    const stored = holder.getBotState().getConfig(BotStateConfigs.AI_SPEND);
    if (stored && stored.current.month === month) return stored;
    return { current: { month, tokens: 0, by: {} }, previous: stored ? stored.current : null };
}

/** Tokens left this month for the archive, and for the submission (or job) when one is named. */
export function tokensLeft(holder: GuildHolder, key?: string, now = Date.now()): number {
    const spend = spendOf(holder, now);
    const cap = holder.getConfigManager().getConfig(GuildConfigs.AGENT_MONTHLY_TOKENS);
    let held = 0, heldForKey = 0;
    for (const reservation of pending.get(holder) ?? []) {
        held += reservation.estimate;
        if (reservation.key === key) heldForKey += reservation.estimate;
    }
    const archiveLeft = Math.max(0, cap - spend.current.tokens - held);
    if (key === undefined || !/^[0-9]{17,20}$/.test(key)) return archiveLeft;
    return Math.min(archiveLeft, Math.max(0, SUBMISSION_TOKEN_CAP - (spend.current.by[key] ?? 0) - heldForKey));
}

/** Whether a call expected to use about `estimate` tokens may run. */
export function canSpend(holder: GuildHolder, key: string, estimate: number, now = Date.now()): boolean {
    return Number.isFinite(estimate) && estimate > 0 && tokensLeft(holder, key, now) >= estimate;
}

/** Claim an estimate synchronously before starting a call. Only actual usage is persisted, once the call settles. */
export function reserveSpend(holder: GuildHolder, key: string, estimate: number, now = Date.now()) {
    if (!canSpend(holder, key, estimate, now)) return null;
    const holds = pending.get(holder) ?? new Set<Reservation>();
    const reservation = { key, estimate };
    holds.add(reservation);
    pending.set(holder, holds);
    return (used: number, completedAt = Date.now()) => {
        if (holds.delete(reservation)) recordSpend(holder, key, used, completedAt);
    };
}

/** Records what a call used, against the archive and the submission or job. */
export function recordSpend(holder: GuildHolder, key: string, tokens: number, now = Date.now()): void {
    if (!Number.isFinite(tokens) || tokens <= 0) return;
    const spend = spendOf(holder, now);
    spend.current.tokens += tokens;
    spend.current.by[key] = (spend.current.by[key] ?? 0) + tokens;
    holder.getBotState().setConfig(BotStateConfigs.AI_SPEND, spend);
}

/** This month's spending, for the digest: tokens used, the cap, and the five biggest spenders. */
export function spendingSummary(holder: GuildHolder, now = Date.now()): { month: string; tokens: number; cap: number; top: [string, number][] } {
    const spend = spendOf(holder, now);
    const top = Object.entries(spend.current.by).sort((a, b) => b[1] - a[1]).slice(0, 5);
    return { month: spend.current.month, tokens: spend.current.tokens, cap: holder.getConfigManager().getConfig(GuildConfigs.AGENT_MONTHLY_TOKENS), top };
}
