import { Snowflake } from "discord.js";
import { Submission } from "./Submission.js";
import fs from "fs/promises";
import { GuildHolder } from "../GuildHolder.js";
import { fileLeaf, managedDirectory, managedFile, safeJoinPath, safeWorkspacePath } from "../utils/SafePath.js";
import { removeDraftFiles } from "../crea/TestingFolder.js";
import { SubmissionConfigs } from "./SubmissionConfigs.js";
import { SubmissionStatus } from "./SubmissionStatus.js";

export class SubmissionsManager {
    private submissions: Map<Snowflake, Submission>;
    private submissionPromises = new Map<Snowflake, Promise<Submission | null>>();
    private makingPromises = new Map<Snowflake, Promise<Submission>>();
    private readonly deletedThreads = new Set<Snowflake>();
    private readonly deletingThreads = new Set<Snowflake>();
    private storagePath: string;
    private guildHolder: GuildHolder;

    constructor(guildHolder: GuildHolder, storagePath: string) {
        this.submissions = new Map();
        this.guildHolder = guildHolder;
        this.storagePath = safeWorkspacePath(storagePath);
    }

    /**
     * Creates a new submission with the given ID.
     * @param id The ID of the submission to create.
     * @returns 
     */
    async makeSubmission(id: Snowflake) {
        return (await this.getOrMakeSubmission(id)).submission
    }

    /**
     * The submission with this ID, creating it if it does not exist yet. Two calls at once (two first messages in a
     * new thread) get the same submission, and only one reports created, so it is initialized once.
     */
    async getOrMakeSubmission(id: Snowflake): Promise<{ submission: Submission, created: boolean }> {
        const existing = await this.getSubmission(id);
        if (this.deletedThreads.has(id)) throw new Error("The submission thread was deleted.");
        if (existing) return { submission: existing, created: false };
        const making = this.makingPromises.get(id) ?? this.submissions.get(id);
        if (making) return { submission: await making, created: false };

        const promise = (async () => {
            const folderPath = safeJoinPath(this.storagePath, fileLeaf(id))
            await managedDirectory(folderPath);
            if (await managedFile(safeJoinPath(folderPath, "submission.json"))) {
                throw new Error("Cannot initialize over an existing submission.");
            }
            const submission = new Submission(this.guildHolder, id, folderPath);
            this.submissions.set(id, submission);
            return submission;
        })()
        this.makingPromises.set(id, promise)
        try {
            return { submission: await promise, created: true }
        } finally {
            this.makingPromises.delete(id)
        }
    }

    /** Drops a submission whose thread was deleted, so nothing writes its folder back. */
    forgetSubmission(id: Snowflake) {
        this.submissions.get(id)?.discard()
        this.submissions.delete(id)
    }

    /** Remove deleted threads from every open-submission list immediately. Let
     * an active save or publication finish before removing its draft files. */
    async threadDeleted(id: Snowflake): Promise<void> {
        this.deletedThreads.add(id);
        if (this.deletingThreads.has(id)) return;
        this.deletingThreads.add(id);
        try {
            const submission = await this.lookup(id);
            if (submission && !submission.canDiscard()) return;
            if (submission && submission.getConfigManager().getConfig(SubmissionConfigs.STATUS) !== SubmissionStatus.ACCEPTED) {
                this.forgetSubmission(id);
                await removeDraftFiles(submission.getFolderPath());
            }
            this.deletedThreads.delete(id);
        } finally {
            this.deletingThreads.delete(id);
        }
    }

    /** Read a live assignment/status without loading, touching or evicting any cached submission. */
    cachedSubmission(id: Snowflake): Submission | undefined {
        return this.submissions.get(id);
    }


    /** A deleted thread may still be draining a save. Only cleanup may load it. */
    async getSubmission(id: Snowflake): Promise<Submission | null> {
        if (this.deletedThreads.has(id)) return null;
        const sub = await this.lookup(id);
        return this.deletedThreads.has(id) || sub?.isDiscarded() ? null : sub;
    }

    /** Register the read before the first filesystem await. Concurrent callers
     * must share the config and the queue, even on a cold cache. */
    private async lookup(id: Snowflake): Promise<Submission | null> {
        const cached = this.submissions.get(id);
        if (cached) {
            cached.updateLastAccessed();
            return cached;
        }
        const pending = this.makingPromises.get(id) ?? this.submissionPromises.get(id);
        if (pending) return pending;

        const loading = this.loadSubmission(id);
        this.submissionPromises.set(id, loading);
        try {
            return await loading;
        } finally {
            this.submissionPromises.delete(id);
        }
    }

    private async loadSubmission(id: Snowflake): Promise<Submission | null> {
        const folderPath = safeJoinPath(this.storagePath, fileLeaf(id));
        try {
            await managedDirectory(folderPath, false);
            await fs.access(safeJoinPath(folderPath, "submission.json"));
        } catch {
            return null;
        }
        const submission = new Submission(this.guildHolder, id, folderPath);
        await submission.load();
        this.submissions.set(id, submission);
        if (this.submissions.size > 10) this.evictOldest(submission);
        return submission;
    }

    private evictOldest(submission: Submission): void {
        // This is a soft bound. An eleventh caller still needs its submission
        // when the other ten have pending work. Only clean, idle entries can go.
        let oldest: Submission | undefined;
        for (const other of this.submissions.values()) {
            if (other !== submission && (!oldest || other.lastAccessed < oldest.lastAccessed) && other.canJunk()) {
                oldest = other;
            }
        }
        if (oldest) this.submissions.delete(oldest.getId());
    }

    public async getSubmissionsList(): Promise<Snowflake[]> {
        const folder = this.storagePath;
        try {
            const files = (await fs.readdir(folder, { withFileTypes: true })).filter(file => file.isDirectory() && /^\d+$/.test(file.name) && !this.deletedThreads.has(file.name));
            // Deleted drafts can retain a Crea test history. Never resurrect them as submissions.
            const submissions: Snowflake[] = [];
            for (let i = 0; i < files.length; i += 32) {
                const active = await Promise.all(files.slice(i, i + 32).map(file =>
                    fs.lstat(safeJoinPath(folder, file.name, "submission.json")).then(stat => stat.isFile() ? file.name : null, () => null)));
                for (const id of active) if (id && !this.deletedThreads.has(id)) submissions.push(id);
            }
            return submissions;
        }
        catch (error) {
            console.error('Error reading submissions directory:', error);
            return [];
        }
    }

    public removeSubmission(id: Snowflake) {
        const submission = this.submissions.get(id);
        if (submission && submission.canJunk()) {
            this.submissions.delete(id);
        }
    }

    /**
     * Purges old submissions that have not been accessed in the last 24 hours.
     */
    async purgeOldSubmissions() {
        for (const id of this.deletedThreads) {
            await this.threadDeleted(id).catch(error => console.error("Could not finish removing a deleted submission:", error));
        }
        const now = Date.now()
        const threshold = 1000 * 60 * 60 * 24 // 1 day

        for (const [id, submission] of this.submissions) {
            if (now - submission.lastAccessed > threshold && submission.canJunk()) this.submissions.delete(id);
        }
    }

    async saveSubmissions() {
        const promises = Array.from(this.submissions.values()).map(submission => submission.save());
        await Promise.all(promises);
    }
}
