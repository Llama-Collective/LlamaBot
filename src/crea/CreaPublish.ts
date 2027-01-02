import { setTimeout as delay } from "node:timers/promises";
import { truncateStringWithEllipsis } from "../utils/StringUtils.js";
import { JobStopped, type Job } from "../staff/Jobs.js";
/**
 * Publishing a submission's tested Crea session with its archive entry (plans/CREA_LLAMABOT_DEVICE_TESTING_2026-12-17.md
 * §16.6, M5.2 and M5.4; the contract is Crea's server/grants/README.md, "Publishing").
 *
 * An editor reviews what to publish (`/crea publish`): Crea drafts which timelines to leave out, the editor adjusts the
 * pre-checked list and confirms, and the choice is kept on the submission. Once the entry is published, the bot asks
 * Crea for the pruned copy and commits it as `<entry>/crea/session.crea.zip` and `<entry>/crea/index.json` in a
 * follow-up commit. Publishing never waits on Crea (decision 41): the copy runs in the background, retried, and a slow
 * or absent Crea only delays it.
 */
import type { KeyObject } from "node:crypto";
import { safeJoinPath } from "../utils/SafePath.js";
import { writeFileAtomic } from "../utils/AtomicFile.js";
import { signMessage, type GrantRole } from "./CreaGrant.js";
import { fetchFileFromCrea, sendToCrea } from "./CreaClient.js";

/** The roles Crea lets prune and export (decision 62). */
export type PublishRole = Extract<GrantRole, "editor" | "admin">;

/** Who confirms, as Crea records it publicly. */
export interface PublishPerson {
    readonly by: string;
    readonly name: string;
    readonly role: PublishRole;
}

/** The editor's confirmation, kept on the submission (`SubmissionConfigs.CREA_PUBLISH`). */
export interface CreaPublishChoice extends PublishPerson {
    /** Timelines (branch ids) the published copy leaves out; empty publishes everything. */
    readonly leaveOut: number[];
    readonly at: number;
}

/** Bound to one confirmed publication. Skipping never removes an earlier GitHub copy. */
export type SessionDecision = { readonly choice: CreaPublishChoice; readonly expected: string } | "skip";

export interface CreaTimeline {
    readonly branch: number;
    readonly owner: string | null;
    readonly ownerName: string | null;
    readonly name: string | null;
    readonly parent: number | null;
}

export interface PruneDraft {
    readonly version?: string;
    readonly folded?: readonly number[];
    readonly timelines: readonly CreaTimeline[];
    readonly leaveOut: readonly { readonly branch: number; readonly reason: string }[];
    readonly keep: readonly { readonly branch: number; readonly reason: string }[];
    readonly summary: string;
}

export type PruneAnswer =
    | { readonly state: "drafting" }
    | { readonly state: "ready"; readonly draft: PruneDraft }
    | { readonly state: "failed"; readonly message: string };

export interface ExportJob {
    readonly job: string;
    readonly state: "queued" | "running" | "done" | "failed";
    readonly message: string | null;
    readonly leftOut: readonly number[] | null;
    readonly needed: readonly number[] | null;
    /** A failed job asking again cannot change (Crea refused the pruning or the session). */
    readonly final: boolean;
}

/** How the bot talks to Crea and waits; tests give their own. */
export interface CreaTransport {
    send(message: string, signal?: AbortSignal): Promise<unknown>;
    fetchFile(message: string, signal?: AbortSignal): Promise<Buffer>;
    sleep(ms: number, signal?: AbortSignal): Promise<void>;
}

export const CREA_TRANSPORT: CreaTransport = {
    send: (message, signal) => sendToCrea(message, undefined, signal),
    fetchFile: (message, signal) => fetchFileFromCrea(message, undefined, signal),
    // A waiting copy never keeps the bot's process alive.
    sleep: (ms, signal) => delay(ms, undefined, { ref: false, signal }),
};

/** Stop this bot's wait and download. There is no remote cancellation in Crea's export protocol. */
export function trackedTransport(transport: CreaTransport, job: Job): CreaTransport {
    async function run<T>(operation: () => Promise<T>): Promise<T> {
        job.checkpoint();
        try { return await operation(); }
        finally { job.checkpoint(); }
    }
    return {
        send: message => run(() => transport.send(message, job.signal)),
        sleep: ms => run(() => transport.sleep(ms, job.signal)),
        fetchFile: message => {
            job.progress("Downloading the Crea copy");
            return run(() => transport.fetchFile(message, job.signal));
        },
    };
}

export interface PublishTarget {
    readonly archive: string;
    readonly submission: string;
    readonly key: KeyObject;
    readonly expected?: string;
}

// ---- reading Crea's answers ---------------------------------------------------------------------------------------

function record(value: unknown): Record<string, unknown> {
    if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error("Crea answered in an unknown shape");
    return value as Record<string, unknown>;
}

function list(value: unknown): unknown[] {
    if (!Array.isArray(value)) throw new Error("Crea answered in an unknown shape");
    return value;
}

function branchOf(value: unknown): number {
    if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) throw new Error("Crea named a timeline in an unknown shape");
    return value;
}

const textOrNull = (value: unknown): string | null => typeof value === "string" ? value : null;
const branchOrNull = (value: unknown): number | null => value === null || value === undefined ? null : branchOf(value);

export function pruneAnswerOf(value: unknown): PruneAnswer {
    const answer = record(value);
    if (answer.state === "drafting") return { state: "drafting" };
    if (answer.state === "failed") return { state: "failed", message: textOrNull(answer.message) ?? "Crea could not draft the suggestion" };
    if (answer.state !== "ready") throw new Error("Crea answered in an unknown shape");
    const draft = record(answer.draft);
    const version = answer.version;
    if (version !== undefined && (typeof version !== "string" || !/^[a-f0-9]{64}$/.test(version)))
        throw new Error("Unknown Crea session version");
    const reasons = (value: unknown) => list(value).map(row => { const item = record(row); return { branch: branchOf(item.branch), reason: textOrNull(item.reason) ?? "" }; });
    return {
        state: "ready",
        draft: {
            ...(version && {version}),
            ...(answer.folded !== undefined && {folded: list(answer.folded).map(branchOf)}),
            timelines: list(draft.timelines).map(row => {
                const item = record(row);
                return { branch: branchOf(item.branch), owner: textOrNull(item.owner), ownerName: textOrNull(item.ownerName), name: textOrNull(item.name), parent: branchOrNull(item.parent) };
            }),
            leaveOut: reasons(draft.leaveOut),
            keep: reasons(draft.keep),
            summary: textOrNull(draft.summary) ?? "",
        },
    };
}

/** Read all saved timelines without starting an export or using the Crea AI budget. */
export async function reviewSession(transport: CreaTransport, target: PublishTarget, person: PublishPerson): Promise<PruneDraft> {
    const answer = record(await transport.send(signMessage({archive: target.archive, kind: "reviewSession",
        submission: target.submission, ...person}, target.key)));
    const view = pruneAnswerOf({state: "ready", version: answer.version, folded: answer.folded,
        draft: {timelines: answer.timelines, leaveOut: [], keep: [], summary: ""}});
    if (view.state !== "ready" || !view.draft.version || !view.draft.folded ||
        new Set(view.draft.timelines.map(row => row.branch)).size !== view.draft.timelines.length)
        throw new Error("Crea could not confirm the session");
    return view.draft;
}

export async function setTimelines(transport: CreaTransport, target: PublishTarget, person: PublishPerson,
    branches: readonly number[], folded: boolean) {
    if (!target.expected || !branches.length) throw new Error("Review these timelines first");
    const answer = record(await transport.send(signMessage({archive: target.archive, kind: "setTimelines",
        submission: target.submission, expected: target.expected, ...person, branches, folded}, target.key)));
    const current = new Set(list(answer.folded).map(branchOf));
    if (answer.ok !== true || branches.some(id => current.has(id) !== folded)) throw new Error("Could not verify the live timelines");
}

export function exportJobOf(value: unknown): ExportJob {
    const answer = record(value);
    const state = answer.state;
    if (state !== "queued" && state !== "running" && state !== "done" && state !== "failed") throw new Error("Crea answered in an unknown shape");
    if (typeof answer.job !== "string") throw new Error("Crea answered in an unknown shape");
    const branches = (value: unknown) => value === null || value === undefined ? null : list(value).map(branchOf);
    return { job: answer.job, state, message: textOrNull(answer.message), leftOut: branches(answer.leftOut), needed: branches(answer.needed), final: answer.final === true };
}

// ---- the review list (`/crea publish`) ----------------------------------------------------------------------------

/** Discord's limit on a select menu's options. */
const MAX_OPTIONS = 25;
/** The timelines the list shows (Discord caps a menu at 25): those suggested for leaving out first, then those kept. */
export function listedTimelines(draft: PruneDraft, page = 0): { readonly shown: PruneDraft["timelines"]; readonly hidden: number } {
    const out = new Set(draft.leaveOut.map(row => row.branch));
    const ordered = draft.timelines.filter(t => out.has(t.branch)).concat(draft.timelines.filter(t => !out.has(t.branch)));
    return { shown: ordered.slice(page * MAX_OPTIONS, (page + 1) * MAX_OPTIONS), hidden: Math.max(0, ordered.length - MAX_OPTIONS) };
}

/** A timeline's line in the list: its name (or number), its owner, and the draft's reason. */
export function timelineOption(draft: PruneDraft, branch: number): { readonly label: string; readonly description: string } {
    const timeline = draft.timelines.find(t => t.branch === branch);
    const reason = draft.leaveOut.find(row => row.branch === branch)?.reason ?? draft.keep.find(row => row.branch === branch)?.reason ?? "";
    const label = truncateStringWithEllipsis(timeline?.name?.trim() || `Timeline ${branch}`, 100);
    const owner = timeline?.ownerName ? `by ${timeline.ownerName}` : "";
    return { label, description: truncateStringWithEllipsis([owner, reason].filter(Boolean).join(" · ").trim() || `Branch ${branch}`, 100) };
}

// ---- the conversation with Crea -------------------------------------------------------------------------------------

/** Asks for the prune draft, polling while Crea drafts, for at most `waitMs`; `drafting` when it is still not ready. */
export async function draftPrune(transport: CreaTransport, target: PublishTarget, person: PublishPerson, waitMs = 90_000, pollMs = 3_000): Promise<PruneAnswer> {
    for (let waited = 0; ; waited += pollMs) {
        const answer = pruneAnswerOf(await transport.send(signMessage({ archive: target.archive, kind: "prune", submission: target.submission, ...person }, target.key)));
        if (answer.state !== "drafting" || waited + pollMs > waitMs) return answer;
        await transport.sleep(pollMs);
    }
}

/** Starts (or finds) the export of the confirmed choice: one job per session revision and set of timelines left out. */
export async function requestExport(transport: CreaTransport, target: PublishTarget, choice: CreaPublishChoice): Promise<ExportJob> {
    const person: PublishPerson = { by: choice.by, name: choice.name, role: choice.role };
    return exportJobOf(await transport.send(signMessage({ archive: target.archive, kind: "export", submission: target.submission,
        ...(target.expected && {expected: target.expected}), leaveOut: choice.leaveOut, ...person }, target.key)));
}

/** Backoff between polls of a running export: 10 s doubling to 5 minutes, about two hours in all. */
export const EXPORT_POLLS: readonly number[] = [10_000, 20_000, 40_000, 80_000, 160_000, ...Array<number>(22).fill(300_000)];

/**
 * Waits for the export of `choice` to finish. A failed job is asked again on the next poll: Crea retries a crash or a
 * cap a minute later, and answers a refusal for good (a timeline that does not exist, leaving out every one), which ends
 * the wait. A Crea that cannot be reached is asked again too.
 */
export async function awaitExport(transport: CreaTransport, target: PublishTarget, choice: CreaPublishChoice, polls: readonly number[] = EXPORT_POLLS): Promise<ExportJob> {
    let last: ExportJob | null = null, failures = 0;
    for (const wait of [0, ...polls]) {
        if (wait > 0) await transport.sleep(wait);
        try {
            last = await requestExport(transport, target, choice);
        } catch (error) {
            if (error instanceof JobStopped) throw error;
            // A refusal (4xx other than 429) is final: the choice or the submission no longer fits.
            const status = Number(/answered (\d+)/.exec(String((error as Error)?.message))?.[1] ?? 0);
            if (status !== 0 && status < 500 && status !== 429) throw error;
            failures += 1;
            continue;
        }
        if (last.state === "done") return last;
        if (last.state === "failed" && last.final) return last;
    }
    if (last !== null) return last;
    throw new Error(`Crea could not be reached (${failures} attempts)`);
}

/** The finished copy: the zip's bytes and the index. */
export async function fetchCopy(transport: CreaTransport, target: PublishTarget, job: string): Promise<{ readonly zip: Buffer; readonly index: unknown }> {
    const fields = { archive: target.archive, kind: "exportFetch", submission: target.submission, job };
    const zip = await transport.fetchFile(signMessage({ ...fields, part: "zip" }, target.key));
    const index = await transport.send(signMessage({ ...fields, part: "index" }, target.key));
    record(index);
    return { zip, index };
}

// ---- the archive copy ---------------------------------------------------------------------------------------------

export const CREA_FOLDER = "crea";
export const CREA_SESSION_FILE = "session.crea.zip";
export const CREA_INDEX_FILE = "index.json";

/** Where a published entry lives and how its files are committed; the repository's lock is taken by `withLock`. */
export interface CopyRepository {
    withLock<T>(work: () => Promise<T>): Promise<T>;
    /** The entry's folder and its post code, or null when the submission has no published entry. */
    entryOf(submission: string): Promise<{ readonly folder: string; readonly code: string } | null>;
    commitAndPush(message: string, paths: string[]): Promise<boolean>;
}

/** Writes the copy into the entry's `crea/` folder and commits it; false when the submission has no entry (any more). */
export async function commitCopy(repository: CopyRepository, submission: string, copy: { readonly zip: Buffer; readonly index: unknown }): Promise<boolean> {
    return repository.withLock(async () => {
        const entry = await repository.entryOf(submission);
        if (entry === null) return false;
        const folder = safeJoinPath(entry.folder, CREA_FOLDER);
        const zipPath = safeJoinPath(folder, CREA_SESSION_FILE), indexPath = safeJoinPath(folder, CREA_INDEX_FILE);
        await writeFileAtomic(zipPath, copy.zip);
        await writeFileAtomic(indexPath, `${JSON.stringify(copy.index, null, 2)}\n`);
        await repository.commitAndPush(`${entry.code}: the tested Crea session`, [zipPath, indexPath]);
        return true;
    });
}

/**
 * The whole copy after a publish: the confirmed export, then the commit. Answers what happened, for the log; never
 * throws for Crea's sake.
 */
export async function copyToArchive(transport: CreaTransport, target: PublishTarget, choice: CreaPublishChoice, repository: CopyRepository, polls: readonly number[] = EXPORT_POLLS): Promise<string> {
    let job: ExportJob;
    try {
        job = await awaitExport(transport, target, choice, polls);
    } catch (error) {
        if (error instanceof JobStopped) throw error;
        return `the Crea copy was not made: ${(error as Error)?.message ?? error}`;
    }
    if (job.state !== "done") return `the Crea copy was not made: ${job.message ?? `the export is still ${job.state}`}`;
    const copy = await fetchCopy(transport, target, job.job);
    return await commitCopy(repository, target.submission, copy) ? `the Crea copy (job ${job.job}) is committed` : "the Crea copy was not committed: the submission has no published entry";
}
