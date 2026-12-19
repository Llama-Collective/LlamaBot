import { currentJob } from "../staff/Jobs.js";
import type { GuildHolder } from "../GuildHolder.js";
import { SubmissionConfigs } from "../submissions/SubmissionConfigs.js";

/**
 * /debug updatesubmissionsstatus: brings every submission up to date with its archive entry (post, tags), reprocesses
 * its images and refreshes its status, putting archived threads back as they were. Problems with one submission are
 * reported through notice (and the next one is done).
 */
export async function refreshAllSubmissionStatuses(guildHolder: GuildHolder, notice: (text: string) => Promise<unknown>): Promise<void> {
    const submissionsById = await guildHolder.getSubmissionsManager().getSubmissionsList();
    for (const [index, submissionID] of submissionsById.entries()) {
        currentJob(guildHolder)?.progress("Refreshing submission status", index, submissionsById.length);
        const submission = await guildHolder.getSubmissionsManager().getSubmission(submissionID);
        if (!submission) {
            await notice(`Submission with ID ${submissionID} not found, skipping.`);
            continue;
        }

        const channel = await submission.getSubmissionChannel(true);
        if (!channel) {
            console.error(`Submission channel for submission ${submissionID} not found.`);
            await notice(`Submission channel for submission ${submissionID} not found, skipping.`);
            continue;
        }
        const isArchived = channel.archived;

        const entry = await guildHolder.getRepositoryManager().findEntryBySubmissionId(submissionID);
        if (entry) {
            guildHolder.getRepositoryManager().updateSubmissionFromEntryData(submission, entry.entry.getData());

            const tags = entry.entry.getData().tags || [];
            submission.getConfigManager().setConfig(SubmissionConfigs.TAGS, tags);
        }

        // update submission images
        // check if there are images
        if (submission.getConfigManager().getConfig(SubmissionConfigs.IMAGES)?.length) {
            await submission.processImages().catch((error) => {
                console.error(`Error processing images for submission ${submissionID}:`, error);
            });
        }

        await submission.save();

        try {
            await submission.statusUpdated();
        } catch (error) {
            console.error(`Error updating status for submission ${submissionID}:`, error);
            await notice(`Error updating status for submission ${submissionID}, check console for details.`);
        }

        if (isArchived) {
            await channel.setArchived(true, 'Re-archiving channel after status update');
        }
    }
}
