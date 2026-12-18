import { isFeatureOn } from "../features/Features.js";
import type { Submission } from "../submissions/Submission.js";
import { onRevisionPosted } from "../submissions/SubmissionHooks.js";
import { SubmissionStatus } from "../submissions/SubmissionStatus.js";
import { SubmissionConfigs } from "../submissions/SubmissionConfigs.js";
import { draftAnnouncement } from "./AnnouncementDraft.js";

/**
 * Drafts the announcement ahead of publishing (aiAnnouncements), so Publish usually opens the pre-filled modal at once:
 * a minute after the last revision of a submission that is ready to publish or already published (a republish).
 */
const DEBOUNCE_MS = 60_000;
const timers = new Map<string, NodeJS.Timeout>();

function schedule(submission: Submission): void {
    const key = `${submission.getGuildHolder().getGuildId()}:${submission.getId()}`;
    const previous = timers.get(key);
    if (previous) clearTimeout(previous);
    timers.set(key, setTimeout(() => {
        timers.delete(key);
        draftIfReady(submission).catch(error => console.error("Failed to draft the announcement:", error));
    }, DEBOUNCE_MS));
}

/**
 * Drafts when, a minute on, the submission is ready to publish or published. The status is read then, not when the
 * revision was posted: the revision that makes a submission ready is posted before its status is updated.
 */
async function draftIfReady(submission: Submission): Promise<void> {
    const fresh = await submission.getGuildHolder().getSubmissionsManager().getSubmission(submission.getId());
    if (!fresh || !isFeatureOn(fresh.getGuildHolder(), "aiAnnouncements")) return;
    const status = fresh.getConfigManager().getConfig(SubmissionConfigs.STATUS);
    if (status !== SubmissionStatus.WAITING && status !== SubmissionStatus.ACCEPTED && status !== SubmissionStatus.NEED_ENDORSEMENT) return;
    // Not in the submission's work queue: a model call must not hold up the people pressing buttons meanwhile.
    await draftAnnouncement(fresh);
}

onRevisionPosted("aiAnnouncements", async submission => {
    if (!isFeatureOn(submission.getGuildHolder(), "aiAnnouncements")) return;
    schedule(submission);
});
