import { lastReviewChange } from "../../review/ReviewChange.js";
import { assignmentView, changedSince } from "../../review/AssignmentRules.js";
import type { Message, Snowflake } from "discord.js";
import { isFeatureOn } from "../../features/Features.js";
import type { Submission } from "../Submission.js";
import { SubmissionConfigs } from "../SubmissionConfigs.js";
import { onSubmissionMessage } from "../SubmissionHooks.js";
import { markBoardDirty } from "../../review/BoardMessage.js";

/**
 * When each person last looked at a submission (plan §11.6.2 "since you last looked"): their last press of a panel
 * button or their last message in the thread, with the revision that was current then. Recorded only where the
 * archive turned `panel` on.
 */

/** The panel shows an endorser's last look; past this it is redrawn even when the revision they saw is the same. */
const STALE_LOOK_MS = 60 * 60 * 1000;

/** Records that the person looked now, and redraws the panel when what it shows about them changes. */
export function recordLook(submission: Submission, userId: Snowflake, now: number = Date.now()): void {
    const config = submission.getConfigManager();
    const looked = config.getConfig(SubmissionConfigs.LAST_LOOKED);
    const previous = looked[userId];
    const revisionId = submission.getRevisionsManager().getCurrentRevision()?.id ?? null;
    config.setConfig(SubmissionConfigs.LAST_LOOKED, { ...looked, [userId]: { at: now, revisionId } });

    const assigned = isFeatureOn(submission.getGuildHolder(), "editorAssignments") && config.getConfig(SubmissionConfigs.ASSIGNED_EDITOR) === userId;
    if (assigned) markBoardDirty(submission.getGuildHolder());
    if (!assigned && !config.getConfig(SubmissionConfigs.ENDORSERS).some(endorser => endorser.id === userId)) return;
    const editedAt = lastReviewChange(submission)?.at;
    const changed = assigned
        ? assignmentView(userId, config.getConfig(SubmissionConfigs.EDITOR_HISTORY), looked, revisionId, editedAt).seen !== "current"
        : changedSince(previous, revisionId, editedAt);
    if (!previous || changed || now - previous.at > STALE_LOOK_MS) schedulePanelRedraw(submission);
}

/**
 * Redraws the panel after the work in progress on the submission (never awaited: callers are in its work queue). Only
 * the panel message is edited; nothing else about the submission is refreshed.
 */
export function schedulePanelRedraw(submission: Submission, needsEdit?: (message: Message) => boolean): void {
    submission.run(async () => {
        const messageId = submission.getConfigManager().getConfig(SubmissionConfigs.STATUS_MESSAGE_ID);
        const channel = await submission.getSubmissionChannel(true);
        if (!messageId || !channel || channel.archived || channel.locked) return;
        const message = await channel.messages.fetch(messageId);
        if (needsEdit && !needsEdit(message)) return;
        // Loaded when needed: the panel module loads this one (through the feature modules).
        const { renderPanel } = await import("../SubmissionPanel.js");
        await renderPanel(submission, message);
    }).catch(error => console.error("Failed to redraw the panel:", error));
}

/** A message or an edit control is not a read receipt for an assignee. */
export function incidentalLook(submission: Submission, userId: Snowflake) {
    if (isFeatureOn(submission.getGuildHolder(), "editorAssignments") &&
        submission.getConfigManager().getConfig(SubmissionConfigs.ASSIGNED_EDITOR) === userId) return;
    recordLook(submission, userId);
}

onSubmissionMessage("panel-last-looked", async (submission, message) => {
    if (!isFeatureOn(submission.getGuildHolder(), "panel")) return;
    if (message.author.bot) return;
    incidentalLook(submission, message.author.id);
});
