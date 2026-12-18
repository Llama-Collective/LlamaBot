import type { RepliableInteraction } from "discord.js";
import { answerEphemeral } from "../interaction/Reply.js";
import type { Submission } from "../submissions/Submission.js";

/** The files posted in the thread, each with Adopt (Replace by default, Add), Compare and Dismiss, ephemeral. (L4) */
export async function showCandidates(interaction: RepliableInteraction, _submission: Submission): Promise<void> {
    await answerEphemeral(interaction, "No files have been posted in this thread.");
}
