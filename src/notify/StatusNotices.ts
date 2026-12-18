import { escapeMarkdown } from "discord.js";
import { SubmissionStatus } from "../submissions/SubmissionStatus.js";

/**
 * Who is told about a submission's status once an archive turns quietBot on, and in what words (plan §11.2 rule 2,
 * §11.3 D, §16.7 "Quiet routing"). The thread gets nothing: the panel shows the state. Only the one person who must
 * act is told, by DM (src/notify/DirectNotice.ts). Pure, so the choices are tested without Discord.
 */

/**
 * What a submission is waiting for, as far as telling someone goes. A line naming someone in the thread (their DMs
 * were closed) is about one of these, and is deleted once the submission is in another.
 */
export type ActionState = "review" | "ready" | "hold" | "accepted" | "rejected" | "retracted";

/** The submission's state for action lines, from its stored status and hold. A hold outranks every live status. */
export function actionState(status: SubmissionStatus, onHold: boolean): ActionState {
    if (status === SubmissionStatus.REJECTED) return "rejected";
    if (status === SubmissionStatus.RETRACTED) return "retracted";
    if (onHold) return "hold";
    if (status === SubmissionStatus.ACCEPTED) return "accepted";
    if (status === SubmissionStatus.WAITING) return "ready";
    return "review";
}

/** A status change that today posts in the thread. */
export type StatusChange = "need_endorsement" | "ready" | "hold" | "rejected" | "retracted";

/** Whom a change is told to, what it says, and the state an action line about it belongs to. */
export type StatusTell = { to: "owner"; state: ActionState; text: string };

/**
 * Who must act after a status change, and what they are told; null when nobody is (needs endorsement: the panel and
 * the review board carry it, and the owner has nothing to do but wait). `name` and `reason` are shown as plain text.
 */
export function statusTell(change: StatusChange, name: string, reason: string): StatusTell | null {
    const post = `**${escapeMarkdown(name || "Your submission")}**`;
    const why = escapeMarkdown(reason) || "No reason provided.";
    switch (change) {
        case "need_endorsement":
            return null;
        case "ready":
            return { to: "owner", state: "ready", text: `${post} is ready to publish: press Publish in the panel.` };
        case "hold":
            return { to: "owner", state: "hold", text: `${post} was put on hold. It cannot be published until an editor releases the hold. Reason: ${why}` };
        case "rejected":
            return { to: "owner", state: "rejected", text: `${post} was rejected. Reason: ${why}` };
        case "retracted":
            return { to: "owner", state: "retracted", text: `${post} was retracted from the archive. Reason: ${why}` };
    }
}

/** What the editor picked by rotation is told (decision 31: a DM, never a ping in the thread). */
export function assignmentText(name: string): string {
    return `You were assigned to review **${escapeMarkdown(name || "a submission")}**.`;
}

/** The short line in the thread for someone whose DMs are closed: it names them, the one mention allowed. */
export function actionLineText(userId: string, text: string): string {
    return `<@${userId}> ${text}`;
}

/** The DM: the text, and a link to the thread so they can act. */
export function directText(text: string, threadUrl: string): string {
    return `${text}\n${threadUrl}`;
}
