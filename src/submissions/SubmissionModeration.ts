import { tellOwnerOfStatus } from "../notify/DirectNotice.js";
import type { Submission } from "./Submission.js";
import { SubmissionConfigs } from "./SubmissionConfigs.js";
import { SubmissionStatus } from "./SubmissionStatus.js";

/**
 * What editors do to a submission (/editorpowers): each change is saved and shown (statusUpdated). Each returns
 * false, changing nothing, when the submission is already in that state. With quietBot on, a hold, rejection or
 * retraction is also told to the thread's owner by DM, with the reason, and so is a released hold that leaves the
 * submission ready to publish (the command's own reply is then private).
 */

/** Tells the owner in the background, so an editor's command is answered within Discord's 3 seconds. */
function tellOwner(submission: Submission, change: "ready" | "hold" | "rejected" | "retracted"): void {
    tellOwnerOfStatus(submission, change).catch(error => console.error("Could not tell the owner of a status change:", error));
}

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
    tellOwner(submission, "hold");
    return true;
}

export async function releaseHold(submission: Submission): Promise<boolean> {
    const config = submission.getConfigManager();
    if (!config.getConfig(SubmissionConfigs.ON_HOLD)) {
        return false;
    }
    config.setConfig(SubmissionConfigs.ON_HOLD, false);
    const wasReady = config.getConfig(SubmissionConfigs.STATUS) === SubmissionStatus.WAITING;
    await submission.statusUpdated();
    // A submission that was ready but held is ready again without a status change: its owner must press Publish.
    if (wasReady && config.getConfig(SubmissionConfigs.STATUS) === SubmissionStatus.WAITING) tellOwner(submission, "ready");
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
    tellOwner(submission, "rejected");
    return true;
}

/** Takes a published submission out of the archive, with the reason. Throws when the retraction fails. */
export async function retractSubmission(submission: Submission, reason: string): Promise<void> {
    const config = submission.getConfigManager();
    const previous = config.getConfig(SubmissionConfigs.RETRACTION_REASON);
    config.setConfig(SubmissionConfigs.RETRACTION_REASON, reason);
    try { await submission.retract(); }
    catch (error) {
        if (isPublished(submission)) config.setConfig(SubmissionConfigs.RETRACTION_REASON, previous);
        throw error;
    }
    tellOwner(submission, "retracted");
}
