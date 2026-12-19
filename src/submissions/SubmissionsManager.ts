import { Snowflake } from "discord.js";
import { Submission } from "./Submission.js";
import fs from "fs/promises";
import { GuildHolder } from "../GuildHolder.js";
import { fileLeaf, managedDirectory, safeJoinPath, safeWorkspacePath } from "../utils/SafePath.js";
import { removeDraftFiles } from "../crea/TestingFolder.js";
import { SubmissionConfigs } from "./SubmissionConfigs.js";
import { SubmissionStatus } from "./SubmissionStatus.js";

export class SubmissionsManager {
    private submissions: Map<Snowflake, Submission>;
    private submissionPromises: Map<Snowflake, Promise<void>>;
    private makingPromises = new Map<Snowflake, Promise<Submission>>();
    private readonly deletedThreads = new Set<Snowflake>();
    private readonly deletingThreads = new Set<Snowflake>();
    private storagePath: string;
    private guildHolder: GuildHolder;

    constructor(guildHolder: GuildHolder, storagePath: string) {
        this.submissions = new Map();
        this.submissionPromises = new Map();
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
        const existing = await this.getSubmission(id)
        if (existing) return { submission: existing, created: false }
        const making = this.makingPromises.get(id)
        if (making) return { submission: await making, created: false }

        const promise = (async () => {
            const folderPath = safeJoinPath(this.storagePath, fileLeaf(id))
            await managedDirectory(folderPath)
            const submission = new Submission(this.guildHolder, id, folderPath)
            this.submissions.set(id, submission)
            return submission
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
            const submission = await (this.makingPromises.get(id) ?? this.getSubmission(id));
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


    /**
     * Retrieves a submission by its ID.
     * @param id The ID of the submission to retrieve.
     * @returns 
     */
    async getSubmission(id: Snowflake): Promise<Submission | null> {
        if (this.submissions.has(id)) {
            const submission = this.submissions.get(id) as Submission
            submission.updateLastAccessed();
            return submission
        }

        if (this.submissionPromises.has(id)) {
            // If a promise is already in progress, wait for it
            const existingPromise = this.submissionPromises.get(id);
            if (existingPromise) {
                await existingPromise.catch(() => { });
            }
            return this.submissions.get(id) || null;
        }

        // Check file system
        const folderPath = safeJoinPath(this.storagePath, fileLeaf(id))
        // check if folder exists
        try {
            await managedDirectory(folderPath, false)
            await fs.access(safeJoinPath(folderPath, 'submission.json'))
        } catch (e) {
            return null
        }

        // Load submission from path
        const submission = new Submission(this.guildHolder, id, folderPath)
        const promise = (async () => {
            try {
                await submission.load();
                this.submissions.set(id, submission);

                if (this.submissions.size > 10) {
                    const junkableSubmissions = Array.from(this.submissions.values()).filter(v => v.canJunk());
                    if (junkableSubmissions.length > 0) {
                        const oldestSubmission = junkableSubmissions.reduce((oldest, current) => {
                            return current.lastAccessed < oldest.lastAccessed ? current : oldest
                        });
                        await oldestSubmission.save();
                        this.submissions.delete(oldestSubmission.getId());
                    }
                }
            } catch (e) {
                console.error('Error loading submission:', e);
            } finally {
                // Always clear pending-load state to avoid permanently stuck IDs.
                this.submissionPromises.delete(id);
            }
        })();

        this.submissionPromises.set(id, promise);
        try {
            await promise;
            return this.submissions.get(id) || null;
        } catch (e) {
            console.error('Error loading submission:', e)
            return null
        }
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

        const submissionsToDelete = []
        for (const [forumThreadId, submission] of this.submissions.entries()) {
            if (now - submission.lastAccessed > threshold && submission.canJunk()) {
                submissionsToDelete.push(forumThreadId)
            }
        }

        for (const forumThreadId of submissionsToDelete) {
            const submission = this.submissions.get(forumThreadId)
            if (submission) {
                await submission.save()
                this.submissions.delete(forumThreadId)
            }
        }
    }

    async saveSubmissions() {
        const promises = Array.from(this.submissions.values()).map(submission => submission.save());
        await Promise.all(promises);
    }
}
