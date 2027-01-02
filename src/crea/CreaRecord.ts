import { createHash, type KeyObject } from "node:crypto";
import { ButtonBuilder, ButtonStyle, escapeMarkdown, MessageFlags } from "discord.js";
import { isFeatureOn } from "../features/Features.js";
import { feedbackControl, findingCounts, recordLink, sessionLink, type FindingCounts } from "./FindingOverview.js";
import { Notifier } from "../notify/Notifier.js";
import { routeNotice } from "../notify/NoticePolicy.js";
import { refreshPublishedTesting, testingDisplayChanged } from "./PublishedTesting.js";
import { publishedChecks } from "./PublishedEvidence.js";
import { isThreadQuiet } from "../notify/ThreadQuiet.js";
import { isTestingStatus } from "../submissions/SubmissionRules.js";
import { button, buttons, canIllustrate, card, illustrate, type Tone } from "../ui/Design.js";
import type { Icon } from "../ui/Icons.js";
import { editExactMessage } from "../ui/Outbound.js";
import type { GuildHolder } from "../GuildHolder.js";
import type { Submission } from "../submissions/Submission.js";
import { SubmissionConfigs } from "../submissions/SubmissionConfigs.js";
import { sendToCrea } from "./CreaClient.js";
import { signMessage } from "./CreaGrant.js";
import { refreshTestingCredits, testingEnabled } from "./TestingCredits.js";
import { compareTestFiles, testFileDetail, testedFiles, type TestedFile } from "./TestedFiles.js";

/** Only the link, counts and test file identities are durable. Findings stay in memory. */
export type CreaRecordState = {
    readonly id: string;
    readonly counts?: FindingCounts;
    readonly people: number;
    readonly conversations: number;
    readonly timelines?: number;
    readonly lastActivity: number | null;
    readonly files?: readonly TestedFile[];
};

export type CreaFinding = {
    readonly at: number;
    readonly branch?: number;
    readonly tried: string;
    readonly supersededBy?: { readonly conversation: string; readonly at: number };
    readonly excluded?: { readonly at: number; readonly by: string };
    readonly observed: string;
    readonly next?: string;
    readonly outcome?: "pass" | "fail" | "mixed" | "invalid";
    readonly conversation: string;
    readonly revision: string | null;
    readonly tester: string;
    readonly files?: readonly TestedFile[];
};
export type FindingNotice = { readonly message: string; readonly stamp: string };
export type CreaRecordSnapshot = CreaRecordState & { readonly featured?: CreaFinding; readonly latest?: CreaFinding; readonly recent?: readonly CreaFinding[] };
const RECORD_ID = /^[A-Za-z0-9_-]{22}$/;
const snowflake = /^\d{17,20}$/;
const count = (n: unknown): n is number => Number.isSafeInteger(n) && (n as number) >= 0;

export {recordLink} from "./FindingOverview.js";

function safeLine(s: unknown, limit = 180): s is string {
    return typeof s === "string" && !!s.trim() && s.length <= limit &&
        !/[\x00-\x1f\u202a-\u202e\u2066-\u2069<>]|\|\||https?:|www\.|#grant=|@(?:everyone|here)|\b(?:bearer\s+|(?:token|api[_ -]?key|password)\s*[:=])/i.test(s);
}

export function finding(input: unknown): CreaFinding | undefined {
    if (!input || typeof input !== "object") return;
    const { at, tried, observed, next, outcome, conversation, revision, tester, files, supersededBy, branch, excluded } = input as Record<string, unknown>;
    if (!count(at) || !safeLine(tried) || !safeLine(observed) || (next !== undefined && !safeLine(next)) ||
        (outcome !== undefined && outcome !== "pass" && outcome !== "fail" && outcome !== "mixed" && outcome !== "invalid") ||
        typeof conversation !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(conversation) ||
        !(revision === null || (typeof revision === "string" && snowflake.test(revision)))) return;
    let replacement: CreaFinding["supersededBy"];
    if (supersededBy !== undefined) {
        if (!supersededBy || typeof supersededBy !== "object") return;
        const target = supersededBy as Record<string, unknown>;
        if (!count(target.at) || target.at <= at || typeof target.conversation !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(target.conversation)) return;
        replacement = { conversation: target.conversation, at: target.at };
    }
    let decision: CreaFinding["excluded"];
    if (excluded !== undefined) {
        if (!excluded || typeof excluded !== "object" || !("at" in excluded) || !count(excluded.at)) return;
        decision = {at: excluded.at, by: "by" in excluded && safeLine(excluded.by, 64) ? excluded.by : "Editor"};
    }
    const used = testedFiles(files);
    return { at, ...(decision && {excluded: decision}), ...(count(branch) && {branch}), ...(replacement && { supersededBy: replacement }), tried: tried.trim(), observed: observed.trim(), ...(typeof next === "string" ? { next: next.trim() } : {}), ...(used && { files: used }),
        ...(outcome ? { outcome } : {}), conversation,
        revision, tester: safeLine(tester, 64) ? tester.trim() : "Tester" };
}

export function findingAppearance(outcome: CreaFinding["outcome"]): { label: string; tone: Tone } {
    switch (outcome) {
        case "pass": return { label: "Pass", tone: "ready" };
        case "fail": return { label: "Fail", tone: "warning" };
        case "mixed": return { label: "Mixed", tone: "waiting" };
        case "invalid": return { label: "Invalid", tone: "muted" };
        default: return { label: "Unrated", tone: "muted" };
    }
}

export function findingEmbed(summary: CreaRecordState, check: CreaFinding, draft?: string) {
    const { label, tone } = findingAppearance(check.outcome);
    const detail = testFileDetail(check.files);
    const older = !draft || check.revision !== draft;
    const evidence = recordLink(summary.id, check);
    const history = check.excluded ? " · Excluded" : check.supersededBy ? " · Superseded" : "";
    const embed = card(`Crea finding · ${label}${history || (detail?.outdated ? " · Potentially outdated" : "")}`, history ? "muted" : detail?.outdated ? "waiting" : tone,
        escapeMarkdown(check.observed))
        .setURL(evidence)
        .setFooter({ text: `Tested by ${check.tester}${older && !detail?.outdated ? " · Earlier draft" : ""}` })
        .addFields(
            { name: "Tried", value: escapeMarkdown(check.tried) },
            ...(check.excluded ? [{name: "In history", value: `Excluded from the verdict by ${escapeMarkdown(check.excluded.by)}.`}] : []),
            ...(detail ? [{ name: detail.label, value: detail.text }] : []),
            ...(check.supersededBy ? [{ name: "Superseded", value: `[View newer result](<${recordLink(summary.id, check.supersededBy)}>)`, inline: true }] : []),
            { name: "Evidence", value: `[View evidence](<${evidence}>)`, inline: !!check.supersededBy },
        );
    if (check.at > 0 && check.at <= 8.64e15) embed.setTimestamp(check.at);
    return embed;
}

/** Keep a stale or replaced result visually distinct from a current pass. */
export async function findingMessage(summary: CreaRecordState, check: CreaFinding, draft: string | undefined, art: boolean, feedback = true) {
    const icon: Icon = check.excluded || check.supersededBy ? "superseded" : testFileDetail(check.files)?.outdated ? "outdated"
        : check.outcome === "pass" ? "testPass" : check.outcome === "fail" ? "testFail" : check.outcome === "mixed" ? "testMixed" : "testing";
    const { embeds, files } = await illustrate(findingEmbed(summary, check, draft), icon, art);
    const actions: ButtonBuilder[] = [];
    const url = sessionLink(summary.id, check);
    if (url) actions.push(new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel("Open in Crea").setURL(url));
    if (feedback && activeFailure(check)) actions.push(button(feedbackControl.write(findingId(summary, check)), "Add to feedback"));
    return { embeds: embeds.map(embed => embed.toJSON()), files, components: actions.length ? [buttons(...actions)] : [], allowedMentions: { parse: [] as never[] } };
}

export function activeFailure(check: CreaFinding) {
    return check.outcome === "fail" && !check.excluded && !check.supersededBy && !check.files?.some(file => file.changed);
}

export function feedbackEnabled(holder: GuildHolder) {
    return isFeatureOn(holder, "messageMenu") || isFeatureOn(holder, "submissionAgent");
}

/** An older server or a malformed optional finding can still supply a valid record link. */
export function recordStateOf(answer: unknown): CreaRecordSnapshot | null {
    if (typeof answer !== "object" || answer === null) return null;
    const { recordId, summary } = answer as { recordId?: unknown; summary?: unknown };
    if (typeof recordId !== "string" || !RECORD_ID.test(recordId) || typeof summary !== "object" || summary === null) return null;
    const { people, conversations, timelines, lastActivity, latest, recent } = summary as Record<string, unknown>;
    if (!count(people) || !count(conversations) || !(lastActivity === null || count(lastActivity))) return null;
    const check = people && conversations && finding(latest);
    const feature = people && conversations && finding((summary as Record<string, unknown>).featured);
    const counts = findingCounts((summary as Record<string, unknown>).counts);
    const files = testedFiles((summary as Record<string, unknown>).files);
    const window = people && conversations && Array.isArray(recent)
        ? recent.slice(0, 32).map(finding).filter((value): value is CreaFinding => !!value) : undefined;
    // Earlier services put a mixed result ahead of a pass. Never attach its
    // evidence to a different verdict, even when the decisive check is older.
    const decisive = counts?.fail ? "fail" : counts?.pass ? "pass" : undefined;
    const featured = [feature, ...(decisive ? [check, ...window ?? []] : [])].find((row): row is CreaFinding =>
        !!row && !row.excluded && !row.supersededBy && row.outcome !== "invalid" && !row.files?.some(f => f.changed) &&
        (!decisive || row.outcome === decisive));
    return { id: recordId, people, conversations, lastActivity, ...(counts && {counts}),
        ...(featured && {featured}), ...(files && { files }), ...(count(timelines) ? { timelines } : {}),
        ...(check && !check.excluded && !check.supersededBy ? { latest: check } : {}), ...(window && { recent: window }) };
}

export function primaryFinding(snapshot: CreaRecordSnapshot): CreaFinding | undefined {
    return snapshot.featured ?? (snapshot.counts?.fail || snapshot.counts?.pass ? undefined : snapshot.latest);
}

export function sameRecordState(a: CreaRecordSnapshot | null, b: CreaRecordSnapshot | null): boolean {
    return a === b || (a !== null && b !== null && a.id === b.id && a.people === b.people &&
        a.conversations === b.conversations && a.lastActivity === b.lastActivity && a.timelines === b.timelines &&
        JSON.stringify(a.counts) === JSON.stringify(b.counts) && JSON.stringify(a.featured) === JSON.stringify(b.featured) &&
        JSON.stringify(a.files) === JSON.stringify(b.files) && JSON.stringify(a.latest) === JSON.stringify(b.latest));
}

export async function fetchCreaRecord(archive: string, submission: string, key: KeyObject, finding?: string): Promise<CreaRecordSnapshot> {
    const state = recordStateOf(await sendToCrea(signMessage({ archive, kind: "record", submission, ...(finding && {finding}) }, key), 2500));
    if (!state) throw new Error("Crea's record answer was not understood");
    return state;
}

type Entry = { until: number; pending?: Promise<CreaRecordSnapshot | null>; followUp?: Promise<CreaRecordSnapshot | null>; value?: CreaRecordSnapshot | null };
const caches = new WeakMap<GuildHolder, Map<string, Entry>>();

export function cachedFinding(submission: Submission, record: CreaRecordState): CreaFinding | undefined {
    const snapshot = caches.get(submission.getGuildHolder())?.get(submission.getId())?.value;
    return snapshot?.id === record.id ? primaryFinding(snapshot) : undefined;
}

/** Query one announcement even after 32 newer results. Never cache the
 * focused response as a notification window or change the panel's read position. */
export async function readFindingRecord(holder: GuildHolder, submission: string, finding: string): Promise<CreaRecordSnapshot | null> {
    const key = holder.getBot().getCreaGrantKey();
    if (!snowflake.test(submission) || !/^[a-f0-9]{24}$/.test(finding) || !testingEnabled(holder) ||
        key?.asymmetricKeyType !== "ed25519") return null;
    return fetchCreaRecord(holder.getGuildId(), submission, key, finding).catch(() => null);
}

/** Coalesce clicks and timed reads. Keep the network request outside the submission work queue. */
export function readCreaRecord(holder: GuildHolder, id: string, force = false): Promise<CreaRecordSnapshot | null> {
    if (!snowflake.test(id) || !testingEnabled(holder)) return Promise.resolve(null);
    const key = holder.getBot().getCreaGrantKey();
    if (key?.asymmetricKeyType !== "ed25519") return Promise.resolve(null);
    const cache = caches.get(holder) ?? new Map<string, Entry>();
    caches.set(holder, cache);
    const existing = cache.get(id);
    if (existing?.pending) {
        if (!force) return existing.pending;
        return existing.followUp ??= existing.pending.then(() => readCreaRecord(holder, id, true));
    }
    if (!force && existing && existing.until > Date.now()) return Promise.resolve(existing.value ?? null);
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

type Refresh = { pending: Promise<void>; followUp?: Promise<void> };
const refreshes = new WeakMap<GuildHolder, Map<string, Refresh>>();
const displayed = new WeakMap<Submission, CreaFinding>();
const archivedEvidence = new WeakMap<Submission, string>();
export function refreshCreaRecord(holder: GuildHolder, id: string, force = false): Promise<void> {
    const running = refreshes.get(holder) ?? new Map<string, Refresh>();
    refreshes.set(holder, running);
    const current = running.get(id);
    if (current) {
        if (!force) return current.pending;
        // A file edit needs a snapshot newer than the request in flight, even when that request fails.
        const again = () => refreshCreaRecord(holder, id, true);
        return current.followUp ??= current.pending.then(again, again);
    }
    const task = (async () => {
        const snapshot = await readCreaRecord(holder, id, force);
        if (!snapshot) {
            if (force) throw new Error("Crea record temporarily unavailable");
            return;
        }
        const submission = await holder.getSubmissionsManager().getSubmission(id);
        if (!submission) return;
        void refreshTestingCredits(submission);
        const { featured, latest, recent, ...summary } = snapshot;
        const focus = primaryFinding(snapshot);
        await submission.run(async () => {
            const configs = submission.getConfigManager();
            if (!isTestingStatus(configs.getConfig(SubmissionConfigs.STATUS)) || !testingEnabled(holder)) return;
            const previous = configs.getConfig(SubmissionConfigs.CREA_RECORD);
            const changed = !sameRecordState(previous, summary);
            const hasPanel = !!configs.getConfig(SubmissionConfigs.STATUS_MESSAGE_ID);
            const checks = recent ?? (latest ? [latest] : []);
            const seen = configs.getConfig(SubmissionConfigs.CREA_FINDINGS_SEEN);
            // Older services exposed only six results per conversation.
            // Backfill the cursor once when a larger window first appears.
            // Preserve suppressed receipts and announce only genuinely new arrivals.
            const expanded = !!seen?.length && previous?.id === summary.id && !previous.counts && !!summary.counts;
            const initialize = hasPanel && (seen === null || expanded);
            if (initialize) {
                const historical = checks.filter(check => previous?.id === summary.id && check.at <= (previous.lastActivity ?? 0));
                const ids = new Set([...(seen ?? []), ...historical.map(check => findingId(summary, check))]);
                configs.setConfig(SubmissionConfigs.CREA_FINDINGS_SEEN, [...ids].slice(-256));
            }
            if (changed || initialize) {
                configs.setConfig(SubmissionConfigs.CREA_RECORD, summary);
                await submission.save();
            }
            if (configs.getConfig(SubmissionConfigs.POST)) {
                // Two different trials can have the same outcome totals. Chat alone should not touch the post.
                const examples = publishedChecks(snapshot);
                const key = JSON.stringify(examples.map(row => [row.conversation, row.at, row.tried, row.observed, row.files]));
                const prior = archivedEvidence.get(submission);
                archivedEvidence.set(submission, key);
                const different = prior !== undefined ? key !== prior
                    : examples.length > 0 && previous?.lastActivity !== summary.lastActivity;
                if (testingDisplayChanged(previous, summary) || different) {
                    void refreshPublishedTesting(submission, snapshot).catch(() => console.warn(`Could not refresh published testing for ${id}.`));
                }
            }
            if (changed || JSON.stringify(focus) !== JSON.stringify(displayed.get(submission))) {
                const {markBoardDirty} = await import("../review/BoardMessage.js");
                markBoardDirty(holder, Date.now(), "review");
                const { schedulePanelRedraw } = await import("../submissions/sections/LastLooked.js");
                if (focus) displayed.set(submission, focus);
                else displayed.delete(submission);
                schedulePanelRedraw(submission);
            }
            if (hasPanel) {
                await announceFindings(submission, summary, checks);
            }
        });
    })().catch(error => {
        if (force) throw error;
        console.warn(`Could not update the Crea testing record for submission ${id}.`);
    })
        .finally(() => running.delete(id));
    running.set(id, { pending: task });
    return task;
}

export const RECORD_REFRESH_DELAYS_MS: readonly number[] = [45_000, 120_000, 300_000, 600_000, 1_800_000];

/** Findings and credit amounts stay in memory. Recover them after a restart without
 * opening a test, walking closed threads or making a new panel. Keep reads serial. */
export async function restoreTestingPanels(holder: GuildHolder): Promise<void> {
    if (!testingEnabled(holder)) return;
    const { openSubmissions } = await import("../review/OpenSubmissions.js");
    for (const { id } of await openSubmissions(holder, { testing: "panels" })) {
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

/** Only findings present in the shared saved record are public. Persist receipts to avoid repeat notices. */
export function findingId(summary: Pick<CreaRecordState, "id">, check: CreaFinding): string {
    return createHash("sha256").update(`${summary.id}:${check.conversation}:${check.at}`).digest("hex").slice(0, 24);
}

/** A reviewed notice may be older than the latest 32 checks. Refresh the
 * normal checklist first and only fetch the specific receipt if necessary. */
export async function refreshFindingDecision(submission: Submission, receipt: string) {
    const holder = submission.getGuildHolder(), id = submission.getId();
    await refreshCreaRecord(holder, id, true);
    const config = submission.getConfigManager();
    if (!config.getConfig(SubmissionConfigs.CREA_FINDING_NOTICES)[receipt]) return;
    const current = caches.get(holder)?.get(id)?.value;
    if (current?.recent?.some(row => findingId(current, row) === receipt)) return;
    const focused = await readFindingRecord(holder, id, receipt);
    const row = focused?.recent?.find(check => findingId(focused, check) === receipt);
    if (!focused || !row) return;
    await submission.run(async () => {
        if (!testingEnabled(holder) || !isTestingStatus(config.getConfig(SubmissionConfigs.STATUS)) ||
            focused.id !== config.getConfig(SubmissionConfigs.CREA_RECORD)?.id ||
            !config.getConfig(SubmissionConfigs.CREA_FINDING_NOTICES)[receipt]) return;
        await announceFindings(submission, focused, [row]);
    });
}

async function announceFindings(submission: Submission, summary: CreaRecordState, findings: readonly CreaFinding[]): Promise<void> {
    const config = submission.getConfigManager();
    const seen = new Set(config.getConfig(SubmissionConfigs.CREA_FINDINGS_SEEN) ?? []);
    const notices = { ...config.getConfig(SubmissionConfigs.CREA_FINDING_NOTICES) };
    // A stored message is also a receipt, even after many suppressed results.
    for (const id of Object.keys(notices)) seen.add(id);
    const selected = config.getConfig(SubmissionConfigs.ATTACHMENTS);
    const feedback = feedbackEnabled(submission.getGuildHolder());
    const pending = findings.flatMap(original => {
        const id = findingId(summary, original);
        const files = compareTestFiles(original.files, selected);
        const detail = testFileDetail(files) ?? null;
        const stamp = createHash("sha256").update(JSON.stringify([detail, original.supersededBy, original.branch, original.outcome, feedback && original.outcome === "fail",
            ...(original.excluded ? [original.excluded] : [])])).digest("hex").slice(0, 24);
        const old = notices[id];
        if (seen.has(id)) {
            if (!old || old.stamp === stamp || original.outcome === "invalid") return [];
            // An unchanged pre-upgrade card does not need a mass edit just for
            // new controls. A real correction/file change still amends it.
            const prior = original.supersededBy ? [detail, original.supersededBy] : detail;
            if (!original.excluded && old.stamp === createHash("sha256").update(JSON.stringify(prior)).digest("hex").slice(0, 24)) return [];
        }
        return [{ id, check: { ...original, files }, stamp }];
    });
    if (!pending.length) return;
    const thread = await submission.getSubmissionChannel(true);
    if (!thread || thread.locked) return;
    const art = canIllustrate(thread.permissionsFor?.(thread.client.user));
    const render = (check: CreaFinding) => findingMessage(summary, check, submission.getRevisionsManager().getCurrentRevision()?.id, art, feedback);
    for (const { id, check, stamp } of pending.sort((a, b) => a.check.at - b.check.at)) {
        const old = notices[id];
        if (seen.has(id)) {
            // Amend our own evidence card in place. Never repost a deleted or
            // hidden finding, ping the tester, or reopen a thread for an edit.
            if (!old || old.stamp === stamp || !snowflake.test(old.message) || thread.archived || thread.id !== submission.getId()) continue;
            try {
                const message = await thread.messages.fetch({ message: old.message, force: true, cache: false });
                if (message.id !== old.message || message.webhookId || message.author.id !== thread.client.user.id ||
                    message.channelId !== thread.id || message.embeds.length !== 1 ||
                    !message.embeds[0].fields.some(field => field.name === "Evidence" &&
                        ["View evidence", "View test"].some(label => field.value === "[" + label + "](<" + recordLink(summary.id, check) + ">)"))) continue;
                await editExactMessage(message, { ...await render(check), attachments: [] });
                notices[id] = { ...old, stamp };
                config.setConfig(SubmissionConfigs.CREA_FINDING_NOTICES, { ...notices });
                await submission.save();
            } catch {
                console.warn(`Could not refresh a Crea finding in submission ${submission.getId()}.`);
            }
            continue;
        }
        if (!check.excluded && !check.supersededBy && check.outcome !== "invalid" && routeNotice(submission.getGuildHolder(), "crea-finding", submission.getId(), isThreadQuiet(submission)) === "post") {
            if (thread.archived) await thread.setArchived(false);
            if (!thread.isSendable()) return;
            const sent = await Notifier.send("crea-finding", thread, {
                ...await render(check), flags: [MessageFlags.SuppressNotifications],
                nonce: id, enforceNonce: true,
            });
            if (sent?.id) {
                notices[id] = { message: sent.id, stamp };
                // Crea returns the 32 most recent visible findings.
                while (Object.keys(notices).length > 32) delete notices[Object.keys(notices)[0]];
                config.setConfig(SubmissionConfigs.CREA_FINDING_NOTICES, { ...notices });
            }
        }
        seen.add(id);
        config.setConfig(SubmissionConfigs.CREA_FINDINGS_SEEN, [...seen].slice(-256));
        await submission.save();
    }
}

type Change = { id: string; reset: boolean };
type ChangeWatch = {
    cursor: string; due: number; running: boolean;
    pending: Change[];
    retry: Map<string, { due: number; reset: boolean }>;
};
const watches = new WeakMap<GuildHolder, ChangeWatch>();

/** One signed long poll per archive. Cursor loss recovers panels after server or bot restarts. */
export function watchCreaRecordsIfDue(holder: GuildHolder): void {
    if (!testingEnabled(holder)) return;
    const key = holder.getBot().getCreaGrantKey();
    if (key?.asymmetricKeyType !== "ed25519") return;
    const state: ChangeWatch = watches.get(holder) ?? { cursor: "", due: 0, running: false, pending: [], retry: new Map() };
    watches.set(holder, state);
    if (state.running || Date.now() < state.due) return;
    state.running = true;
    state.due = Date.now() + 5_000;
    void (async () => {
        if (!state.pending.length) {
            const result = await sendToCrea(signMessage({ archive: holder.getGuildId(), kind: "recordChanges", cursor: state.cursor }, key), 35_000) as { cursor?: unknown; reset?: unknown; submissions?: unknown };
            if (typeof result?.cursor !== "string" || !/^[A-Za-z0-9_-]{16}:\d{1,16}$/.test(result.cursor) || typeof result.reset !== "boolean" ||
                !Array.isArray(result.submissions) || result.submissions.length > 512 || !result.submissions.every(id => typeof id === "string" && snowflake.test(id))) throw new Error("Invalid Crea change response");
            if (!testingEnabled(holder)) return;
            const { openSubmissions } = await import("../review/OpenSubmissions.js");
            const ids = result.reset ? (await openSubmissions(holder, { testing: "watch" })).map(entry => entry.id) : result.submissions;
            const changes = new Map<string, boolean>();
            for (const id of ids) changes.set(id, result.reset);
            // Failed records can rejoin a later batch without blocking this one or the next poll.
            for (const [id, retry] of state.retry) {
                if (retry.due > Date.now() && !changes.has(id)) continue;
                changes.set(id, (changes.get(id) ?? true) && retry.reset);
                state.retry.delete(id);
            }
            state.pending = [...changes].map(([id, reset]) => ({ id, reset }));
            state.cursor = result.cursor;
        }
        // Recheck eligibility when each item reaches the front. A burst can take several minutes.
        while (state.pending.length && testingEnabled(holder)) {
            const { id, reset } = state.pending.shift()!;
            try {
                const submission = await holder.getSubmissionsManager().getSubmission(id);
                if (!submission) continue;
                const config = submission.getConfigManager();
                if (!isTestingStatus(config.getConfig(SubmissionConfigs.STATUS))) continue;
                if (reset && !config.getConfig(SubmissionConfigs.CREA_RECORD) && !Object.keys(config.getConfig(SubmissionConfigs.CREA_AVATARS)).length) continue;
                await refreshCreaRecord(holder, id, true);
            } catch {
                state.retry.set(id, { due: Date.now() + 30_000, reset });
            }
            // The guild loop already limits us to one submission per tick. Re-arm immediately
            // so the next saved check doesn't wait behind five seconds of idle time per record.
            state.due = 0;
            return;
        }
    })().catch(() => { state.due = Date.now() + 30_000; }).finally(() => { state.running = false; });
}
