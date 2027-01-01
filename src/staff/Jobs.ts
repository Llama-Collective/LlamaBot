import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import type { GuildHolder } from "../GuildHolder.js";

/** One job belongs to one live guild. Keep no prompts, source text, keys, errors or signed URLs here. */
export type JobInfo = {
    kind: string;
    owner?: string;
    channel?: string;
    /** Sensitive administration tasks require an administrator even to inspect or stop them. */
    admin?: boolean;
    /** A transaction that has already begun must finish without interruption. */
    atomic?: boolean;
};
export type JobStatus = "queued" | "working" | "waiting" | "stopping" | "cancelled" | "completed" | "failed";
export class JobStopped extends Error {
    constructor() { super("Cancelled by staff."); }
}

const archives = new WeakMap<GuildHolder, Map<string, Job>>();
const context = new AsyncLocalStorage<Job>();
const HOUR = 60 * 60_000;

export class Job {
    readonly id: string;
    readonly started = Date.now();
    readonly controller = new AbortController();
    status: JobStatus = "queued";
    updated = this.started;
    stage = "";
    done = 0;
    total?: number;
    private committing = false;
    private onStop?: () => void;
    private expiry?: NodeJS.Timeout;

    constructor(readonly holder: GuildHolder, readonly info: JobInfo) {
        const jobs = registry(holder);
        let id: string;
        do { id = "J" + randomUUID().slice(0, 7).toUpperCase(); } while (jobs.has(id));
        this.id = id;
        jobs.set(this.id, this);
    }

    get active() { return ["queued", "working", "waiting", "stopping"].includes(this.status); }
    get signal() { return this.controller.signal; }
    get cancelMode() { return this.info.atomic ? "locked" : this.committing ? "after" : "now"; }

    /** Human-readable stage comes from the operation, never raw input or a model answer. */
    progress(stage: string, done = 0, total?: number): void {
        this.checkpoint();
        this.updated = Date.now();
        this.stage = stage;
        this.done = done;
        this.total = total;
        if (!this.signal.aborted) this.status = "working";
    }

    /** A clarification or a preview waiting for its owner. */
    wait(stage: string, onStop: () => void): void {
        this.progress(stage, this.done, this.total);
        this.status = "waiting";
        this.onStop = onStop;
        clearTimeout(this.expiry);
        this.expiry = setTimeout(() => this.stop(), HOUR).unref();
    }

    stop(): string {
        if (!this.active) return `${this.id} has already ended.`;
        if (this.info.atomic) return `${this.id} is committing a change and cannot be interrupted.`;
        if (this.signal.aborted) return `${this.id} is already stopping.`;
        const wasWaiting = this.status === "waiting";
        this.status = "stopping";
        this.controller.abort(new JobStopped());
        if (wasWaiting) {
            const cleanup = this.onStop;
            this.finish("cancelled");
            cleanup?.();
        }
        return wasWaiting ? `Cancelled ${this.id}.` : this.committing
            ? `Stopping ${this.id} after the current change. Completed work will be kept.` : `Stopping ${this.id}.`;
    }

    checkpoint(): void {
        if (this.signal.aborted && !this.committing) throw new JobStopped();
    }

    /** Stop at the boundary of a single forum post, file or repository transaction. */
    async commit<T>(work: () => Promise<T>): Promise<T> {
        this.checkpoint();
        const prior = this.committing;
        this.committing = true;
        try { return await work(); }
        finally { this.committing = prior; }
    }

    finish(status: "completed" | "cancelled" | "failed" = "completed"): void {
        this.status = this.signal.aborted ? "cancelled" : status;
        this.updated = Date.now();
        this.onStop = undefined;
        clearTimeout(this.expiry);
    }

    async run<T>(work: () => Promise<T>): Promise<T> {
        this.checkpoint();
        if (!this.active) throw new Error("This job has ended.");
        this.status = "working";
        this.onStop = undefined;
        clearTimeout(this.expiry);
        return context.run(this, work);
    }
}

function registry(holder: GuildHolder): Map<string, Job> {
    const jobs = archives.get(holder) ?? new Map<string, Job>();
    archives.set(holder, jobs);
    const now = Date.now();
    let recent = 0;
    for (const job of [...jobs.values()].reverse()) {
        if (job.status === "waiting" && now - job.updated > HOUR) job.stop();
        if (!job.active && (now - job.updated > HOUR || ++recent > 30)) jobs.delete(job.id);
    }
    return jobs;
}

export function listJobs(holder: GuildHolder, recent = false): Job[] {
    return [...registry(holder).values()].filter(job => recent || job.active).reverse();
}

export function findJob(holder: GuildHolder, id: string): Job | undefined {
    return registry(holder).get(id.toUpperCase());
}

export function currentJob(holder: GuildHolder): Job | undefined {
    const job = context.getStore();
    return job?.holder === holder && job.active ? job : undefined;
}

/** A model call inside an import shares its stop signal. Detached callbacks start a job of their own. */
export async function withJob<T>(holder: GuildHolder, info: JobInfo, work: (job: Job) => Promise<T>): Promise<T> {
    const parent = currentJob(holder);
    if (parent) {
        parent.checkpoint();
        return work(parent);
    }
    const job = new Job(holder, info);
    try {
        const result = await job.run(() => work(job));
        job.finish();
        return result;
    } catch (error) {
        job.finish("failed");
        throw job.signal.aborted ? new JobStopped() : error;
    }
}

/** Fire-and-forget hooks must not inherit the stop signal or lifetime of the action that caused them. */
export function detached<T>(work: () => T): T {
    return context.exit(work);
}

export function jobSignal(holder: GuildHolder, timeout: number): AbortSignal {
    const deadline = AbortSignal.timeout(timeout);
    const job = currentJob(holder);
    return job && job.cancelMode === "now" ? AbortSignal.any([deadline, job.signal]) : deadline;
}
