import type { Interaction, RepliableInteraction } from "discord.js";
import type { GuildHolder } from "../GuildHolder.js";
import type { Submission } from "../submissions/Submission.js";
import { answerEphemeral } from "./Reply.js";

/** A check on who may act on a submission (permissions/Permissions.ts: canEditSubmission, canPublishSubmission…). */
export type SubmissionPermission = (interaction: Interaction, submission: Submission) => boolean;

/** What the person is told when the guard stops them; each defaults to the wording most handlers use. */
export type SubmissionGuardWording = {
    /** The interaction has no channel (only modals can lack one). Default "Submission ID not found". */
    noChannel?: string;
    /** The channel is not a submission thread. Default "Submission not found". */
    notFound?: string;
    /** The permission check refused. Default "You do not have permission to use this!". */
    denied?: string;
};

/**
 * The submission whose thread the interaction came from, if the person may act on it (`permission`, or no check when
 * null). Otherwise answers the person privately with the wording and gives null, so a handler only returns.
 */
export async function withSubmission(
    guildHolder: GuildHolder,
    interaction: RepliableInteraction,
    permission: SubmissionPermission | null,
    wording: SubmissionGuardWording = {},
): Promise<Submission | null> {
    const channelId = interaction.channelId;
    if (!channelId) {
        await answerEphemeral(interaction, wording.noChannel ?? "Submission ID not found");
        return null;
    }
    const submission = await guildHolder.getSubmissionsManager().getSubmission(channelId);
    if (!submission) {
        await answerEphemeral(interaction, wording.notFound ?? "Submission not found");
        return null;
    }
    if (permission && !permission(interaction, submission)) {
        await answerEphemeral(interaction, wording.denied ?? "You do not have permission to use this!");
        return null;
    }
    return submission;
}
