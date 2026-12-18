import type { MessageComponentInteraction } from "discord.js";
import { answerEphemeral } from "../interaction/Reply.js";
import type { Submission } from "../submissions/Submission.js";

/**
 * "Ask AI to edit" (§11.3 B, submissionAgent): opens the instruction modal; the result is an ephemeral preview with a
 * diff and Accept or Discard, and the post changes only on Accept. Called from the panel's Edit post menu. (L5)
 */
export async function showAiEditModal(interaction: MessageComponentInteraction, _submission: Submission): Promise<void> {
    await answerEphemeral(interaction, "Asking the AI to edit is not available yet.");
}
