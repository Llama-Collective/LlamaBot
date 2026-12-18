import { MessageFlags, type InteractionReplyOptions, type RepliableInteraction } from "discord.js";

/** What answering needs of an interaction; every repliable interaction has it. */
export type Answerable = {
    readonly deferred: boolean;
    readonly replied: boolean;
    reply(options: InteractionReplyOptions): Promise<unknown>;
    followUp(options: InteractionReplyOptions): Promise<unknown>;
};

/**
 * Answers the person who acted, privately, and acknowledges the interaction exactly once: the reply when nothing has
 * answered yet, a follow-up when the handler already replied or deferred (a reply then throws, and the answer would be
 * lost). Mentions are off unless `options.allowedMentions` says otherwise. Never throws: a failure is logged.
 */
export async function answerEphemeral(
    interaction: Answerable,
    content: string,
    options: Omit<InteractionReplyOptions, "content" | "flags"> = {},
): Promise<void> {
    const message: InteractionReplyOptions = { allowedMentions: { parse: [] }, ...options, content, flags: MessageFlags.Ephemeral };
    try {
        if (interaction.deferred || interaction.replied) {
            await interaction.followUp(message);
        } else {
            await interaction.reply(message);
        }
    } catch (error) {
        console.error("Error answering interaction:", error);
    }
}

/**
 * Acknowledges a component press or a modal sent from a message without saying anything, when the handler had nothing
 * to say and has not acknowledged it (Discord otherwise shows "This interaction failed"). The message stays as it is.
 * Never throws: a failure is logged.
 */
export async function acknowledgeSilently(interaction: RepliableInteraction): Promise<void> {
    if (interaction.deferred || interaction.replied) return;
    try {
        if (interaction.isMessageComponent()) {
            await interaction.deferUpdate();
        } else if (interaction.isModalSubmit() && interaction.isFromMessage()) {
            await interaction.deferUpdate();
        }
    } catch (error) {
        console.error("Error acknowledging interaction:", error);
    }
}
