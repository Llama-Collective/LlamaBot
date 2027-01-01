import { detached } from "../staff/Jobs.js";
import type { Message } from "discord.js";
import type { Revision } from "./Revision.js";
import type { RevisionMeta } from "./RevisionPosting.js";
import type { Submission } from "./Submission.js";

/**
 * Where the bot's own features (plan §16.7) learn what happens in a submission: a message posted in its thread, and a
 * revision made. Each feature registers its hooks once, when its module is loaded (src/features/featureModules.ts),
 * and checks its own flag. Message hooks run in the submission's work queue, one message at a time: they record what
 * they need and schedule anything slow (a model call) instead of waiting for it. A failing hook is logged and the
 * others still run.
 */

export type MessageHook = (submission: Submission, message: Message) => Promise<void>;
export type RevisionHook = (submission: Submission, revision: Revision, meta: RevisionMeta) => Promise<void>;
export type StartHook = (submission: Submission) => Promise<void>;

const messageHooks = new Map<string, MessageHook>();
const revisionHooks = new Map<string, RevisionHook>();
const startHooks = new Map<string, StartHook>();

/** Called once when a new submission has been set up (its panel posted, its extraction started), in its work queue. */
export function onSubmissionStarted(name: string, hook: StartHook): void {
    startHooks.set(name, hook);
}

export async function runStartHooks(submission: Submission): Promise<void> {
    for (const [name, hook] of startHooks) {
        await detached(() => hook(submission)).catch(error => console.error(`Submission start hook ${name} failed:`, error));
    }
}

/** Called for every message a person posts in a submission thread after its first (not the bot's, not the starter). */
export function onSubmissionMessage(name: string, hook: MessageHook): void {
    messageHooks.set(name, hook);
}

/** Called after the live draft has been saved and shown (saveDraft). */
export function onRevisionPosted(name: string, hook: RevisionHook): void {
    revisionHooks.set(name, hook);
}

export async function runMessageHooks(submission: Submission, message: Message): Promise<void> {
    for (const [name, hook] of messageHooks) {
        await hook(submission, message).catch(error => console.error(`Submission message hook ${name} failed:`, error));
    }
}

export function runRevisionHooks(submission: Submission, revision: Revision, meta: RevisionMeta): void {
    for (const [name, hook] of revisionHooks) {
        detached(() => hook(submission, revision, meta)).catch(error => console.error(`Revision hook ${name} failed:`, error));
    }
}
