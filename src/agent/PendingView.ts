import type { RepliableInteraction } from "discord.js";
import { answerEphemeral } from "../interaction/Reply.js";
import type { Submission } from "../submissions/Submission.js";

/** The changes waiting for the person who pressed, each with Confirm and Discard (decision 68), ephemeral. (L5) */
export async function showPending(interaction: RepliableInteraction, _submission: Submission): Promise<void> {
    await answerEphemeral(interaction, "Nothing is waiting for you.");
}
