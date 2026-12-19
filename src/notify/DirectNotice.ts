import { retireOutput } from "../support/RemovalLimits.js";
import { ButtonBuilder, ButtonStyle, type Snowflake } from "discord.js";
import { buttons, page, type Page } from "../ui/Design.js";
import { isFeatureOn } from "../features/Features.js";
import type { Submission } from "../submissions/Submission.js";
import { SubmissionConfigs } from "../submissions/SubmissionConfigs.js";
import { submissionContact } from "../submissions/SubmissionContact.js";
import { Notifier } from "./Notifier.js";
import { isThreadQuiet } from "./ThreadQuiet.js";
import { actionLineText, actionState, statusTell, type ActionState, type StatusChange } from "./StatusNotices.js";

const notices: Record<ActionState | "assignment", Pick<Page, "title" | "tone" | "pose">> = {
    assignment: { title: "A review for you", pose: "review" },
    review: { title: "Ready for review", pose: "review" },
    ready: { title: "Ready to publish", tone: "ready", pose: "done" },
    hold: { title: "On hold", tone: "waiting" },
    accepted: { title: "Published", tone: "ready", pose: "done" },
    rejected: { title: "Submission rejected", tone: "warning", pose: "rejected" },
    retracted: { title: "Post retracted", tone: "muted", pose: "retracted" },
};

export function directNotice(state: ActionState | "assignment", text: string, url: string) {
    return page({
        ...notices[state], description: text,
        controls: [buttons(new ButtonBuilder().setStyle(ButtonStyle.Link).setURL(url).setLabel("Open submission"))],
    }, true);
}

/**
 * Telling the one person who must act, once an archive turns quietBot on (plan §11.2 rule 2, §11.3 D, §16.7): a DM,
 * never a ping in the thread. Only when the DM cannot be delivered (their DMs are closed) does one short line in the
 * thread name them, and it is deleted once the state it was about has moved on (`clearActionLine`, called whenever the
 * submission's status is updated). A submission keeps at most one such line (SubmissionConfigs.ACTION_LINE).
 */

/** The thread's link, for the DM. */
function threadUrl(submission: Submission): string {
    return `https://discord.com/channels/${submission.getGuildHolder().getGuildId()}/${submission.getId()}`;
}

/**
 * Sends `text` to the person by DM, with a link to the thread. If the DM fails, posts `<@them> text` in the thread
 * instead and remembers it as the submission's action line about `state` (replacing an earlier one). Says how they
 * were told; never throws.
 */
export async function tellPerson(
    submission: Submission,
    userId: Snowflake,
    text: string,
    state: ActionState,
    category: "status" | "assignment" = "status",
): Promise<"dm" | "thread" | "failed"> {
    const holder = submission.getGuildHolder();
    const user = await holder.getBot().client.users.fetch(userId).catch(() => null);
    if (user) {
        const sent = await Notifier.send(category, user, await directNotice(category === "assignment" ? category : state, text, threadUrl(submission)))
            .then(() => true, () => false);
        if (sent) return "dm";
    }

    if (isThreadQuiet(submission)) return "failed";
    // An assignment fallback must not replace a pending notice for the author.
    if (category === "assignment" && submission.getConfigManager().getConfig(SubmissionConfigs.ACTION_LINE)) return "failed";
    // Their DMs are closed. routeNotice drops "status" in a quiet archive, and this line is posted anyway: it is the
    // designed exception (§11.2 rule 2), the one message in the thread that names the person who must act.
    try {
        const channel = await submission.getSubmissionChannel();
        if (!channel) return "failed";
        await deleteActionLine(submission);
        const message = await Notifier.send("status", channel, { content: actionLineText(userId, text), allowedMentions: { parse: [], users: [userId] } });
        submission.getConfigManager().setConfig(SubmissionConfigs.ACTION_LINE, { messageId: message.id, userId, state, category });
        await submission.save();
        return "thread";
    } catch (error) {
        console.error(`Could not tell ${userId} about submission ${submission.getId()}:`, error);
        return "failed";
    }
}

/** A handoff can change the editor without changing the submission's status. */
export async function clearAssignmentLine(submission: Submission, previous: Snowflake): Promise<void> {
    const line = submission.getConfigManager().getConfig(SubmissionConfigs.ACTION_LINE);
    if (!line || line.userId !== previous || line.category === "status") return;
    await deleteActionLine(submission);
    await submission.save();
}

/** Deletes the action line, if any, whatever it was about. */
async function deleteActionLine(submission: Submission): Promise<void> {
    const config = submission.getConfigManager();
    const line = config.getConfig(SubmissionConfigs.ACTION_LINE);
    if (!line) return;
    config.setConfig(SubmissionConfigs.ACTION_LINE, null);
    const channel = await submission.getSubmissionChannel(true).catch(() => null);
    const message = await channel?.messages.fetch(line.messageId).catch(() => null);
    if (message) await retireOutput(submission.getGuildHolder(), message, "This reminder has expired.").catch(() => {});
}

/**
 * Deletes the action line once the state it was about has moved on (it stays while the submission is still in that
 * state). Does nothing when there is none, so it is safe to call with quietBot off. Never throws.
 */
export async function clearActionLine(submission: Submission, newState: ActionState): Promise<void> {
    const line = submission.getConfigManager().getConfig(SubmissionConfigs.ACTION_LINE);
    if (!line || line.state === newState) return;
    try {
        await deleteActionLine(submission);
        await submission.save();
    } catch (error) {
        console.error(`Could not delete the action line of submission ${submission.getId()}:`, error);
    }
}

/** The submission's current state for action lines. */
export function currentActionState(submission: Submission): ActionState {
    const config = submission.getConfigManager();
    return actionState(config.getConfig(SubmissionConfigs.STATUS), config.getConfig(SubmissionConfigs.ON_HOLD));
}

/** The submission's name for the person told: its extracted name, else the thread's. */
async function submissionName(submission: Submission): Promise<string> {
    const name = submission.getConfigManager().getConfig(SubmissionConfigs.NAME);
    if (name) return name;
    const channel = await submission.getSubmissionChannel(true).catch(() => null);
    return channel?.name ?? "";
}

/** The reason an editor gave for the change, as stored. */
function reasonFor(submission: Submission, change: StatusChange): string {
    const config = submission.getConfigManager();
    switch (change) {
        case "hold": return config.getConfig(SubmissionConfigs.HOLD_REASON);
        case "rejected": return config.getConfig(SubmissionConfigs.REJECTION_REASON);
        case "retracted": return config.getConfig(SubmissionConfigs.RETRACTION_REASON);
        default: return "";
    }
}

/**
 * With quietBot on, tells the thread's owner about a status change that is theirs to act on (statusTell decides; needs
 * endorsement tells nobody). With quietBot off it does nothing: the thread gets today's message from the caller.
 */
export async function tellOwnerOfStatus(submission: Submission, change: StatusChange): Promise<void> {
    if (!isFeatureOn(submission.getGuildHolder(), "quietBot")) return;
    const tell = statusTell(change, await submissionName(submission), reasonFor(submission, change));
    if (!tell) return;
    const channel = await submission.getSubmissionChannel(true).catch(() => null);
    const ownerId = submissionContact(submission, channel?.ownerId);
    if (!ownerId || ownerId === submission.getGuildHolder().getBot().client.user?.id) return; // a thread the bot made (imports)
    await tellPerson(submission, ownerId, tell.text, tell.state);
}
