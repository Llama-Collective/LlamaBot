import type { Snowflake } from "discord.js";
import type { Submission } from "../submissions/Submission.js";
import { SubmissionConfigs } from "../submissions/SubmissionConfigs.js";
import type { PendingChange, PendingPayload } from "../submissions/SubmissionState.js";

/**
 * The changes waiting for someone to confirm them (decision 68), stored in the submission's `pending_changes`. Callers
 * run inside the submission's work queue. The list is kept short: past the cap the oldest go first.
 */

export const PENDING_MAX = 25;

/** Who a change waits for, who asked, and what it does in one line. */
export type PendingHead = {
    readonly forUser: Snowflake;
    readonly requestedBy: Snowflake | "agent";
    readonly summary: string;
    readonly sourceMessageId?: Snowflake;
};

type Checklist = Extract<PendingChange, { kind: "checklist" }>;

/**
 * The checklist is a suggestion for unanswered questions. An empty selection is an answer.
 * Re-read it when rendering and again inside the submission queue at confirmation. Tags belong
 * to the suggested channel, even on older saved proposals that still say "AI filled the checklist".
 */
export function openChecklist(submission: Submission, original: Checklist): Checklist | null {
    const config = submission.getConfigManager();
    const channel = config.getConfig(SubmissionConfigs.ARCHIVE_CHANNEL_ID);
    const change = { ...original, summary: "Suggested checklist answers" };
    if (config.getConfig(SubmissionConfigs.AUTHORS) !== null) delete change.authors;
    if (channel || config.getConfig(SubmissionConfigs.TAGS) !== null) delete change.archiveChannelId;
    if (config.getConfig(SubmissionConfigs.TAGS) !== null || !original.archiveChannelId ||
        (channel && original.archiveChannelId !== channel)) delete change.tags;
    if (config.getConfig(SubmissionConfigs.IMAGES) !== null) delete change.imageIds;
    if (config.getConfig(SubmissionConfigs.ATTACHMENTS) !== null) delete change.attachmentIds;
    return change.authors?.length || change.archiveChannelId || change.tags?.length || change.imageIds?.length ||
        change.attachmentIds?.length ? change : null;
}

export function pendingChanges(submission: Submission): PendingChange[] {
    const stored = submission.getConfigManager().getConfig(SubmissionConfigs.PENDING_CHANGES);
    return stored.flatMap(change => change.kind === "checklist" ? openChecklist(submission, change) ?? [] : change);
}

/** The changes a person sees: their own, or every one for staff. */
export function pendingFor(submission: Submission, userId: Snowflake, seesAll: boolean): PendingChange[] {
    return pendingChanges(submission).filter(change => seesAll || change.forUser === userId);
}

export function addPending(submission: Submission, head: PendingHead, payload: PendingPayload, now = Date.now()): PendingChange {
    const id = `${now.toString(36)}${Math.random().toString(36).slice(2, 6)}`;
    const change = { id, at: now, ...head, ...payload } as PendingChange;
    const list = [...pendingChanges(submission), change].slice(-PENDING_MAX);
    submission.getConfigManager().setConfig(SubmissionConfigs.PENDING_CHANGES, list);
    return change;
}

export function findPending(submission: Submission, id: string): PendingChange | null {
    return pendingChanges(submission).find(change => change.id === id) ?? null;
}

export function removePending(submission: Submission, id: string): void {
    const list = pendingChanges(submission);
    if (!list.some(change => change.id === id)) return;
    submission.getConfigManager().setConfig(SubmissionConfigs.PENDING_CHANGES, list.filter(change => change.id !== id));
}

/** Runs work on the submission as it is now in the cache (it may have been reloaded while a model call ran), in its queue. */
export async function onFreshSubmission(submission: Submission, work: (fresh: Submission) => Promise<void>): Promise<void> {
    const fresh = await submission.getGuildHolder().getSubmissionsManager().getSubmission(submission.getId());
    if (!fresh) return;
    await fresh.run(() => work(fresh));
}
