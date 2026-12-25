import { escapeMarkdown, MessageFlags, type Snowflake } from "discord.js";
import { routeNotice } from "../notify/NoticePolicy.js";
import { Notifier } from "../notify/Notifier.js";
import { isThreadQuiet } from "../notify/ThreadQuiet.js";
import { clip, silent } from "../ui/Design.js";
import { tellOwnerOfStatus } from "../notify/DirectNotice.js";
import type { Submission } from "./Submission.js";
import { SubmissionConfigs } from "./SubmissionConfigs.js";
import { SubmissionStatus } from "./SubmissionStatus.js";

/** Tells the owner in the background, so an editor's command is answered within Discord's 3 seconds. */
function tellOwner(submission: Submission, change: "rejected" | "retracted"): void {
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

/** Slash commands and agent approvals share one quiet, public receipt in the submission.
 * Saving first makes a failed Discord post safe to recover from without repeating the action. */
export async function setReviewHold(submission: Submission, by: Snowflake, held: boolean, reason = ""): Promise<string> {
    const config = submission.getConfigManager();
    const previous = config.getConfig(SubmissionConfigs.ON_HOLD);
    if (previous === held) return held ? "This submission is already on hold." : "There is no hold to release.";
    const oldReason = config.getConfig(SubmissionConfigs.HOLD_REASON);
    const why = held ? reason.trim() : "";
    config.setConfig(SubmissionConfigs.ON_HOLD, held);
    config.setConfig(SubmissionConfigs.HOLD_REASON, why);
    try {
        await submission.save(true);
    } catch (error) {
        config.setConfig(SubmissionConfigs.ON_HOLD, previous);
        config.setConfig(SubmissionConfigs.HOLD_REASON, oldReason);
        throw error;
    }
    await submission.statusUpdated({ holdChanged: true });
    const receipt = held ? "Submission put on hold." : "Hold released.";
    if (isThreadQuiet(submission)) return receipt + " This thread is quiet.";
    const ready = !held && config.getConfig(SubmissionConfigs.STATUS) === SubmissionStatus.WAITING &&
        !config.getConfig(SubmissionConfigs.IS_LOCKED);
    const notice = held
        ? `<@${by}> put this submission **on hold**.` + (why ? "\n" + clip(escapeMarkdown(why), 1800) : "")
        : `<@${by}> **released the hold**.` + (ready ? " The draft is ready to publish." : "");
    try {
        const thread = await submission.getSubmissionChannel(true);
        const holder = submission.getGuildHolder();
        if (thread && thread.id === submission.getId() && thread.guildId === holder.getGuildId() &&
            !thread.archived && !thread.locked && thread.isSendable() &&
            routeNotice(holder, "review-hold", thread.id, isThreadQuiet(submission)) === "post") {
            await Notifier.send("review-hold", thread, {
                content: notice, allowedMentions: silent,
                flags: [MessageFlags.SuppressEmbeds, MessageFlags.SuppressNotifications],
            });
            return receipt;
        }
    } catch {
        console.warn("Could not post the saved review hold change.");
    }
    return receipt + " The thread notice couldn’t be sent.";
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
