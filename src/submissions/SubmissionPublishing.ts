import type { PublishCommitMessage } from "./Publish.js";
import type { Submission } from "./Submission.js";
import { SubmissionConfigs } from "./SubmissionConfigs.js";
import { SubmissionStatus } from "./SubmissionStatus.js";
import { copyCreaSessionLater } from "../crea/CreaPublishing.js";
import type { SessionDecision } from "../crea/CreaPublish.js";
import { requestHealthScan } from "../health/ArchiveHealth.js";

/** Publishing a submission to the archive and retracting it, one at a time. */
export class SubmissionPublishing {
    private publishLock: boolean = false;

    constructor(private readonly submission: Submission) { }

    public get inProgress(): boolean { return this.publishLock; }

    public async publish(silent: boolean = false, force: boolean = false, reprocessImages: boolean = false, details?: PublishCommitMessage,
        statusCallback?: (status: string) => Promise<void>, session?: SessionDecision) {
        if (this.publishLock) {
            throw new Error('Publish is already in progress');
        }
        if (this.submission.imagesProcessing || this.submission.attachmentsProcessing) throw new Error("Wait for the files to finish processing.");
        if (this.submission.getRevisionsManager().isUpdating) throw new Error("Wait for the current draft edit to finish.");
        const submission = this.submission;
        const guildHolder = submission.getGuildHolder();
        const progress = async (status: string) => {
            try {
                await statusCallback?.(status);
            } catch {
                console.warn("Could not update the publication progress message.");
            }
        };
        this.publishLock = true;
        try {
            if (submission.shouldOptimizeAttachments()) {
                await submission.optimizeAttachments(progress);
            }
            const { oldEntryData, newEntryData, cover } = await guildHolder.getRepositoryManager()
                .addOrUpdateEntryFromSubmission(submission, force, reprocessImages, details, progress);

            // The entry is published: record that before announcing it, so a failed announcement cannot leave a
            // published entry whose submission does not say it is accepted.
            guildHolder.getRepositoryManager().updateSubmissionFromEntryData(submission, newEntryData);
            submission.getConfigManager().setConfig(SubmissionConfigs.STATUS, SubmissionStatus.ACCEPTED);
            if (session && session !== "skip") submission.getConfigManager().setConfig(SubmissionConfigs.CREA_PUBLISH, session.choice);
            if (submission.areEndorsersRequired()) {
                submission.setLock(true, 'Auto-locked after publish to prevent republishing. Please contact an editor/endorser to unlock it if needed.');
            }
            await submission.save(true);
            requestHealthScan(guildHolder);
            await progress('Finalizing publication...');
            if (!silent) {
                await guildHolder.logUpdate(oldEntryData, newEntryData, details, cover)
                    .catch(() => console.warn(`Published ${submission.getId()} but could not post the archive notice.`));
            }
            // The tested Crea session follows in its own commit, never holding up the publish (M5.4).
            const exporting = session !== "skip" ? copyCreaSessionLater(guildHolder, submission, undefined, session?.expected) : undefined;
            await submission.statusUpdated();
            return { exporting };
        } finally {
            this.publishLock = false;
        }
    }

    public async retract() {
        if (this.publishLock) {
            throw new Error('Retract is already in progress');
        }
        const submission = this.submission;
        const guildHolder = submission.getGuildHolder();
        this.publishLock = true;
        try {
            const reason = submission.getConfigManager().getConfig(SubmissionConfigs.RETRACTION_REASON);
            const { oldEntryData, cover } = await guildHolder.getRepositoryManager().retractSubmission(submission, reason);
            // The entry is gone: record that before announcing it (as in publish).
            submission.getConfigManager().setConfig(SubmissionConfigs.STATUS, SubmissionStatus.RETRACTED);
            await submission.save(true);
            requestHealthScan(guildHolder);
            await guildHolder.logRetraction(oldEntryData, reason, cover)
                .catch(() => console.warn(`Retracted ${submission.getId()} but could not post the archive notice.`));
            await submission.statusUpdated();
        } finally {
            this.publishLock = false;
        }
    }
}
