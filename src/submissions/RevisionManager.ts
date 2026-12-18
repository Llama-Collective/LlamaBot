import { Snowflake } from "discord.js";
import { Submission } from "./Submission.js";
import { SubmissionConfigs } from "./SubmissionConfigs.js";
import { Revision, RevisionReference } from "./Revision.js";
import fs from "fs/promises";
import { RevisionEmbed } from "../embed/RevisionEmbed.js";
import { safeJoinPath, safeWorkspacePath } from "../utils/SafePath.js";
import { writeFileAtomic } from "../utils/AtomicFile.js";

export class RevisionManager {
    submission: Submission;
    revisionsFolder: string;

    constructor(submission: Submission, revisionsFolder: string) {
        this.submission = submission;
        this.revisionsFolder = safeWorkspacePath(revisionsFolder);
    }

    public getRevisionsList(): RevisionReference[] {
        return this.submission.getConfigManager().getConfig(SubmissionConfigs.REVISIONS);
    }

    public async getRevisionById(id: Snowflake): Promise<Revision | null> {
        try {
            const filePath = safeJoinPath(this.revisionsFolder, `${id}.json`);
            const data = await fs.readFile(filePath, 'utf-8');
            const revision: Revision = JSON.parse(data);
            if (!revision.references) revision.references = []; // legacy
            return revision;
        } catch (error) {
            console.error(`Failed to read revision ${id}:`, error);
            return null;
        }
    }

    public async createRevision(revision: Revision): Promise<Revision> {

        const filePath = safeJoinPath(this.revisionsFolder, `${revision.id}.json`);

        // if the folder doesn't exist, create it
        if (!await fs.access(this.revisionsFolder).then(() => true).catch(() => false)) {
            await fs.mkdir(this.revisionsFolder, { recursive: true });
        }

        // Write the revision to the file
        await writeFileAtomic(filePath, JSON.stringify(revision, null, 2));

        const revisionsList = this.getRevisionsList();
        const reference: RevisionReference = {
            id: revision.id,
            isCurrent: false
        }
        revisionsList.push(reference);
        this.submission.getConfigManager().setConfig(SubmissionConfigs.REVISIONS, revisionsList);

        return revision;
    }

    public async updateRevision(revision: Revision) {
        const filePath = safeJoinPath(this.revisionsFolder, `${revision.id}.json`);
        // if the folder doesn't exist, create it
        if (!await fs.access(this.revisionsFolder).then(() => true).catch(() =>
            false)) {
            await fs.mkdir(this.revisionsFolder, { recursive: true });
        }
        // Write the revision to the file
        await writeFileAtomic(filePath, JSON.stringify(revision, null, 2));
    }

    public async setCurrentRevision(id: Snowflake, updateCurrent: boolean = true) {
        const revisionsList = this.getRevisionsList();
        const oldCurrentRevisions = revisionsList.filter(r => r.isCurrent);
        const channel = await this.submission.getSubmissionChannel();
        if (!channel) {
            console.error('Submission channel not found');
            return;
        }

        await Promise.all(oldCurrentRevisions.map(async (revision) => {
            const revisionData = await this.getRevisionById(revision.id);
            if (!revisionData) return;
            const messages = await Promise.all(revisionData.messageIds.map(async (messageId) => {
                return await channel.messages.fetch(messageId);
            }));
            await RevisionEmbed.editRevisionMessages(messages, this.submission, revisionData, false);
        }));

        for (const revision of revisionsList) {
            revision.isCurrent = (revision.id === id);
        }
        this.submission.getConfigManager().setConfig(SubmissionConfigs.REVISIONS, revisionsList);

        if (updateCurrent) {
            const revisionData = await this.getRevisionById(id);
            if (!revisionData) return;
            const messages = await Promise.all(revisionData.messageIds.map(async (messageId) => {
                return await channel.messages.fetch(messageId);
            }));

            await RevisionEmbed.editRevisionMessages(messages, this.submission, revisionData, true);
        }
    }

    public isRevisionCurrent(id: Snowflake): boolean {
        const revisionsList = this.getRevisionsList();
        const revision = revisionsList.find(r => r.id === id);
        return revision ? revision.isCurrent : false;
    }

    public getCurrentRevision(): RevisionReference | null {
        const revisionsList = this.getRevisionsList();
        const currentRevision = revisionsList.find(r => r.isCurrent);
        if (!currentRevision) return null;
        return currentRevision;
    }
}
