import { outbound } from "../ui/Outbound.js";
import { explainLimit } from "./CheckedInteraction.js";
import { MessageFlags, type InteractionReplyOptions, type RepliableInteraction } from "discord.js";

/** What answering needs of an interaction; every repliable interaction has it. */
export type Answerable = {
    readonly attachmentSizeLimit?: number;
    readonly deferred: boolean;
    readonly replied: boolean;
    reply(options: InteractionReplyOptions): Promise<unknown>;
    followUp(options: InteractionReplyOptions): Promise<unknown>;
};

/** Validate the whole private answer, including all controls and files, before the first part goes out. */
export async function privateAnswer(
    interaction: Answerable,
    content: string,
    options: Omit<InteractionReplyOptions, "content" | "flags"> = {}
) {
    const messages = await outbound(
        { allowedMentions: { parse: [] }, ...options, content, flags: MessageFlags.Ephemeral },
        "split",
        interaction.attachmentSizeLimit
    );
    let result;
    for (const [index, part] of messages.entries()) {
        const message = part as InteractionReplyOptions;
        result =
            index || interaction.deferred || interaction.replied
                ? await interaction.followUp(message)
                : await interaction.reply(message);
    }
    return result;
}

/**
 * Answers the person who acted, privately, and acknowledges the interaction exactly once: the reply when nothing has
 * answered yet, a follow-up when the handler already replied or deferred (a reply then throws, and the answer would be
 * lost). Mentions are off unless `options.allowedMentions` says otherwise. Never throws: a failure is logged.
 */
export async function answerEphemeral(
    interaction: Answerable,
    content: string,
    options: Omit<InteractionReplyOptions, "content" | "flags"> = {}
): Promise<void> {
    try {
        await privateAnswer(interaction, content, options);
    } catch (error) {
        if (await explainLimit(interaction, error)) return;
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
