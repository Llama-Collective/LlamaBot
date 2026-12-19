import type { KeyObject } from "node:crypto";
import type { GuildHolder } from "../GuildHolder.js";
import type { Submission } from "../submissions/Submission.js";
import { SubmissionConfigs } from "../submissions/SubmissionConfigs.js";
import { CREA_APP_URL, sendToCrea } from "./CreaClient.js";
import { signMessage } from "./CreaGrant.js";
import { refreshTestingCredits, testingEnabled } from "./TestingCredits.js";

/** Only the link and counts are durable. Public assistant findings live in memory until refreshed. */
export type CreaRecordState = {
    readonly id: string;
    readonly people: number;
    readonly conversations: number;
    readonly timelines?: number;
    readonly lastActivity: number | null;
};

export type CreaFinding = {
    readonly at: number;
    readonly tried: string;
    readonly observed: string;
    readonly next: string;
    readonly conversation: string;
    readonly revision: string | null;
    readonly tester: string;
};
type Snapshot = CreaRecordState & { readonly latest?: CreaFinding };
const RECORD_ID = /^[A-Za-z0-9_-]{22}$/;
const snowflake = /^\d{17,20}$/;
const count = (n: unknown): n is number => Number.isSafeInteger(n) && (n as number) >= 0;

export function recordLink(id: string, focus?: Pick<CreaFinding, "conversation" | "at">): string {
    const url = new URL("record/", CREA_APP_URL.replace(/\/*$/, "/"));
    url.searchParams.set("r", id);
    if (focus) {
        url.searchParams.set("c", focus.conversation);
        url.searchParams.set("t", String(focus.at));
    }
    return url.href;
}

function safeLine(s: unknown, limit = 180): s is string {
    return typeof s === "string" && !!s.trim() && s.length <= limit &&
        !/[\x00-\x1f\u202a-\u202e\u2066-\u2069<>]|\|\||https?:|www\.|#grant=|@(?:everyone|here)|\b(?:bearer\s+|(?:token|api[_ -]?key|password)\s*[:=])/i.test(s);
}

function finding(input: unknown): CreaFinding | undefined {
    if (!input || typeof input !== "object") return;
    const { at, tried, observed, next, conversation, revision, tester } = input as Record<string, unknown>;
    if (!count(at) || !safeLine(tried) || !safeLine(observed) || !safeLine(next) ||
        typeof conversation !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(conversation) ||
        !(revision === null || (typeof revision === "string" && snowflake.test(revision)))) return;
    return { at, tried: tried.trim(), observed: observed.trim(), next: next.trim(), conversation,
        revision, tester: safeLine(tester, 64) ? tester.trim() : "Tester" };
}

/** An older server or a malformed optional finding can still supply a valid record link. */
export function recordStateOf(answer: unknown): Snapshot | null {
    if (typeof answer !== "object" || answer === null) return null;
    const { recordId, summary } = answer as { recordId?: unknown; summary?: unknown };
    if (typeof recordId !== "string" || !RECORD_ID.test(recordId) || typeof summary !== "object" || summary === null) return null;
    const { people, conversations, timelines, lastActivity, latest } = summary as Record<string, unknown>;
    if (!count(people) || !count(conversations) || !(lastActivity === null || count(lastActivity))) return null;
    const check = people && conversations && finding(latest);
    return { id: recordId, people, conversations, lastActivity, ...(count(timelines) ? { timelines } : {}), ...(check ? { latest: check } : {}) };
}

export function sameRecordState(a: Snapshot | null, b: Snapshot | null): boolean {
    return a === b || (a !== null && b !== null && a.id === b.id && a.people === b.people &&
        a.conversations === b.conversations && a.lastActivity === b.lastActivity && a.timelines === b.timelines &&
        JSON.stringify(a.latest) === JSON.stringify(b.latest));
}

export async function fetchCreaRecord(archive: string, submission: string, key: KeyObject): Promise<Snapshot> {
    const state = recordStateOf(await sendToCrea(signMessage({ archive, kind: "record", submission }, key), 2500));
    if (!state) throw new Error("Crea's record answer was not understood");
    return state;
}

type Entry = { until: number; pending?: Promise<Snapshot | null>; value?: Snapshot | null };
const caches = new WeakMap<GuildHolder, Map<string, Entry>>();

export function cachedFinding(submission: Submission, record: CreaRecordState): CreaFinding | undefined {
    const snapshot = caches.get(submission.getGuildHolder())?.get(submission.getId())?.value;
    return snapshot?.id === record.id ? snapshot.latest : undefined;
}

/** Coalesce clicks and timed reads. Keep the network request outside the submission work queue. */
export function readCreaRecord(holder: GuildHolder, id: string): Promise<Snapshot | null> {
    if (!snowflake.test(id) || !testingEnabled(holder)) return Promise.resolve(null);
    const key = holder.getBot().getCreaGrantKey();
    if (key?.asymmetricKeyType !== "ed25519") return Promise.resolve(null);
    const cache = caches.get(holder) ?? new Map<string, Entry>();
    caches.set(holder, cache);
    const existing = cache.get(id);
    if (existing?.pending) return existing.pending;
    if (existing && existing.until > Date.now()) return Promise.resolve(existing.value ?? null);
    const entry: Entry = { until: 0, value: existing?.value };
    cache.delete(id);
    if (cache.size >= 256) cache.delete(cache.keys().next().value!);
    cache.set(id, entry);
    entry.pending = fetchCreaRecord(holder.getGuildId(), id, key).catch(() => null).then(result => {
        entry.value = result;
        entry.until = Date.now() + 15_000;
        entry.pending = undefined;
        return result;
    });
    return entry.pending;
}

const refreshes = new WeakMap<GuildHolder, Map<string, Promise<void>>>();
const displayed = new WeakMap<Submission, CreaFinding>();
export function refreshCreaRecord(holder: GuildHolder, id: string): Promise<void> {
    const running = refreshes.get(holder) ?? new Map<string, Promise<void>>();
    refreshes.set(holder, running);
    const current = running.get(id);
    if (current) return current;
    const task = (async () => {
        const snapshot = await readCreaRecord(holder, id);
        if (!snapshot) return;
        const submission = await holder.getSubmissionsManager().getSubmission(id);
        if (!submission) return;
        void refreshTestingCredits(submission);
        const { latest, ...summary } = snapshot;
        await submission.run(async () => {
            const configs = submission.getConfigManager();
            const changed = !sameRecordState(configs.getConfig(SubmissionConfigs.CREA_RECORD), summary);
            if (changed) {
                configs.setConfig(SubmissionConfigs.CREA_RECORD, summary);
                await submission.save();
            }
            if (changed || JSON.stringify(latest) !== JSON.stringify(displayed.get(submission))) {
                const { schedulePanelRedraw } = await import("../submissions/sections/LastLooked.js");
                if (latest) displayed.set(submission, latest);
                else displayed.delete(submission);
                schedulePanelRedraw(submission);
            }
        });
    })().catch(() => console.warn(`Could not update the Crea testing record for submission ${id}.`))
        .finally(() => running.delete(id));
    running.set(id, task);
    return task;
}

export const RECORD_REFRESH_DELAYS_MS: readonly number[] = [45_000, 120_000, 300_000, 600_000, 1_800_000];

/** Findings and credit amounts stay in memory. Recover them after a restart without
 * opening a test, walking closed threads or making a new panel. Keep reads serial. */
export async function restoreTestingPanels(holder: GuildHolder): Promise<void> {
    if (!testingEnabled(holder)) return;
    const { openSubmissions } = await import("../review/OpenSubmissions.js");
    for (const { id } of await openSubmissions(holder, { withTestPanel: true })) {
        if (!testingEnabled(holder)) break;
        await refreshCreaRecord(holder, id);
    }
}
const schedules = new WeakMap<GuildHolder, Map<string, Set<NodeJS.Timeout>>>();

/** One schedule per submission. Extra testers cannot multiply the background requests. */
export function refreshCreaRecordLater(holder: GuildHolder, id: string): void {
    const archive = schedules.get(holder) ?? new Map<string, Set<NodeJS.Timeout>>();
    schedules.set(holder, archive);
    const timers = archive.get(id) ?? new Set<NodeJS.Timeout>();
    for (const timer of timers) clearTimeout(timer);
    timers.clear();
    archive.set(id, timers);
    for (const delay of RECORD_REFRESH_DELAYS_MS) {
        const timer = setTimeout(() => {
            timers.delete(timer);
            if (!timers.size) archive.delete(id);
            void refreshCreaRecord(holder, id);
        }, delay).unref();
        timers.add(timer);
    }
}
