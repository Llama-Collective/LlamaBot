import type { PublishCommitMessage } from "./Publish.js";
import type { Submission } from "./Submission.js";
import { SubmissionConfigs } from "./SubmissionConfigs.js";
import { SubmissionStatus } from "./SubmissionStatus.js";
import { copyCreaSessionLater } from "../crea/CreaPublishing.js";
import { requestHealthScan } from "../health/ArchiveHealth.js";

/** Publishing a submission to the archive and retracting it, one at a time. */
export class SubmissionPublishing {
    private publishLock: boolean = false;

    constructor(private readonly submission: Submission) { }

    public get inProgress(): boolean { return this.publishLock; }

    public async publish(silent: boolean = false, force: boolean = false, reprocessImages: boolean = false, details?: PublishCommitMessage, statusCallback?: (status: string) => Promise<void>) {
        if (this.publishLock) {
            throw new Error('Publish is already in progress');
        }
        if (this.submission.imagesProcessing || this.submission.attachmentsProcessing) throw new Error("Wait for the files to finish processing.");
        if (this.submission.getRevisionsManager().isUpdating) throw new Error("Wait for the current draft edit to finish.");
        const submission = this.submission;
        const guildHolder = submission.getGuildHolder();
        this.publishLock = true;
        try {
            if (submission.shouldOptimizeAttachments()) {
                await submission.optimizeAttachments(statusCallback);
            }
            const { oldEntryData, newEntryData } = await guildHolder.getRepositoryManager().addOrUpdateEntryFromSubmission(submission, force, reprocessImages, details, statusCallback);

            if (statusCallback) {
                await statusCallback('Finalizing publication...');
            }

            // The entry is published: record that before announcing it, so a failed announcement cannot leave a
            // published entry whose submission does not say it is accepted.
            guildHolder.getRepositoryManager().updateSubmissionFromEntryData(submission, newEntryData);
            submission.getConfigManager().setConfig(SubmissionConfigs.STATUS, SubmissionStatus.ACCEPTED);
            requestHealthScan(guildHolder);
            if (submission.areEndorsersRequired()) {
                submission.setLock(true, 'Auto-locked after publish to prevent republishing. Please contact an editor/endorser to unlock it if needed.');
            }
            try {
                if (!silent) {
                    await guildHolder.logUpdate(oldEntryData, newEntryData, details);
                }
            } finally {
                await submission.statusUpdated();
            }
            // The tested Crea session follows in its own commit, never holding up the publish (M5.4).
            copyCreaSessionLater(guildHolder, submission);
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
            const oldEntryData = await guildHolder.getRepositoryManager().retractSubmission(submission, reason);
            // The entry is gone: record that before announcing it (as in publish).
            submission.getConfigManager().setConfig(SubmissionConfigs.STATUS, SubmissionStatus.RETRACTED);
            requestHealthScan(guildHolder);
            try {
                await guildHolder.logRetraction(oldEntryData, reason);
            } finally {
                await submission.statusUpdated();
            }
        } finally {
            this.publishLock = false;
        }
    }
}
