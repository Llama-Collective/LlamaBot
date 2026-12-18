import type { Submission } from "./Submission.js";
import { SubmissionConfigs } from "./SubmissionConfigs.js";
import { SubmissionStatus } from "./SubmissionStatus.js";

/**
 * What editors do to a submission (/editorpowers): each change is saved and shown (statusUpdated). Each returns
 * false, changing nothing, when the submission is already in that state.
 */

export function isPublished(submission: Submission): boolean {
    return submission.getConfigManager().getConfig(SubmissionConfigs.STATUS) === SubmissionStatus.ACCEPTED;
}

export async function clearEndorsements(submission: Submission): Promise<boolean> {
    const endorsements = submission.getConfigManager().getConfig(SubmissionConfigs.ENDORSERS);
    if (endorsements.length === 0) {
        return false;
    }
    submission.getConfigManager().setConfig(SubmissionConfigs.ENDORSERS, []);
    await submission.statusUpdated();
    return true;
}

/** Locks it against republishing, with the reason. */
export async function lockSubmission(submission: Submission, reason: string): Promise<boolean> {
    const config = submission.getConfigManager();
    if (config.getConfig(SubmissionConfigs.IS_LOCKED)) {
        return false;
    }
    config.setConfig(SubmissionConfigs.IS_LOCKED, true);
    config.setConfig(SubmissionConfigs.LOCK_REASON, reason);
    await submission.statusUpdated();
    return true;
}

export async function unlockSubmission(submission: Submission): Promise<boolean> {
    const config = submission.getConfigManager();
    if (!config.getConfig(SubmissionConfigs.IS_LOCKED)) {
        return false;
    }
    config.setConfig(SubmissionConfigs.IS_LOCKED, false);
    await submission.statusUpdated();
    return true;
}

/** Holds it: it cannot be published until the hold is released. */
export async function holdSubmission(submission: Submission, reason: string): Promise<boolean> {
    const config = submission.getConfigManager();
    if (config.getConfig(SubmissionConfigs.ON_HOLD)) {
        return false;
    }
    config.setConfig(SubmissionConfigs.ON_HOLD, true);
    config.setConfig(SubmissionConfigs.HOLD_REASON, reason);
    await submission.statusUpdated();
    return true;
}

export async function releaseHold(submission: Submission): Promise<boolean> {
    const config = submission.getConfigManager();
    if (!config.getConfig(SubmissionConfigs.ON_HOLD)) {
        return false;
    }
    config.setConfig(SubmissionConfigs.ON_HOLD, false);
    await submission.statusUpdated();
    return true;
}

/** Rejects it for good (false when it is published: retract it instead). */
export async function rejectSubmission(submission: Submission, reason: string): Promise<boolean> {
    if (isPublished(submission)) {
        return false;
    }
    const config = submission.getConfigManager();
    config.setConfig(SubmissionConfigs.STATUS, SubmissionStatus.REJECTED);
    config.setConfig(SubmissionConfigs.REJECTION_REASON, reason);
    await submission.statusUpdated();
    return true;
}

/** Takes a published submission out of the archive, with the reason. Throws when the retraction fails. */
export async function retractSubmission(submission: Submission, reason: string): Promise<void> {
    submission.getConfigManager().setConfig(SubmissionConfigs.RETRACTION_REASON, reason);
    await submission.retract();
    submission.getConfigManager().setConfig(SubmissionConfigs.STATUS, SubmissionStatus.RETRACTED);

    await submission.statusUpdated();
}
