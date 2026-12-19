import { MessageFlags, type ApplicationCommandOptionChoiceData, type InteractionReplyOptions } from "discord.js";
import { checkModal, DiscordLimitError, OPTION_TEXT, SELECT_OPTIONS } from "../ui/DiscordLimits.js";
import { outbound, type OutboundMessage } from "../ui/Outbound.js";
import { truncateStringWithEllipsis } from "../utils/StringUtils.js";
import type { Answerable } from "./Reply.js";

/** Labels are display text. Never shorten a choice value into a different lookup key. */
export function autocompleteChoices(input: readonly ApplicationCommandOptionChoiceData[]) {
    const choices: ApplicationCommandOptionChoiceData[] = [];
    const seen = new Set<string | number>();
    for (const choice of input) {
        const value = choice.value;
        if (seen.has(value) || !choice.name?.trim()) continue;
        if (
            typeof value === "string"
                ? !value.length || value.length > OPTION_TEXT
                : !Number.isFinite(value) || Math.abs(value) > 2 ** 53
        )
            continue;
        seen.add(value);
        const name = truncateStringWithEllipsis(choice.name.trim(), OPTION_TEXT, "…");
        choices.push({ name, value });
        if (choices.length === SELECT_OPTIONS) break;
    }
    return choices;
}

/** The gateway and any component collectors hand handlers this view. No mutation of Discord.js
 * instances or prototypes. State and methods always refer to the original interaction. */
export function checkedInteraction<T extends { readonly attachmentSizeLimit?: number }>(interaction: T): T {
    return new Proxy(interaction, {
        get(target, method) {
            const original = Reflect.get(target, method, target);
            if (typeof original !== "function") return original;
            if (method === "showModal")
                return async (modal: unknown, ...args: unknown[]) => {
                    checkModal(modal);
                    return Reflect.apply(original, target, [modal, ...args]);
                };
            if (method === "respond")
                return (choices: ApplicationCommandOptionChoiceData[]) =>
                    Reflect.apply(original, target, [autocompleteChoices(choices)]);
            if (method === "reply" || method === "followUp" || method === "editReply" || method === "update") {
                return async (input: OutboundMessage) => {
                    const create = method === "reply" || method === "followUp";
                    const messages = await outbound(input, create ? "split" : "single", target.attachmentSizeLimit, !create);
                    if (messages.length > 1 && typeof Reflect.get(target, "followUp") !== "function") {
                        throw new DiscordLimitError("This interaction cannot send a continuation.");
                    }
                    let result: unknown;
                    for (const [index, message] of messages.entries()) {
                        const send = index === 0 ? original : Reflect.get(target, "followUp");
                        if (typeof send !== "function")
                            throw new DiscordLimitError("This interaction cannot send a continuation.");
                        const response = await Reflect.apply(send, target, [message]);
                        if (index === 0) result = response;
                    }
                    return result;
                };
            }
            return original.bind(target);
        },
    });
}

/** A rejected local payload is safe to explain, including after the handler acknowledged the click. */
export async function explainLimit(interaction: Answerable, error: unknown): Promise<boolean> {
    if (!(error instanceof DiscordLimitError)) return false;
    const reply: InteractionReplyOptions = {
        content: error.message,
        flags: MessageFlags.Ephemeral,
        allowedMentions: { parse: [] },
    };
    try {
        if (interaction.deferred || interaction.replied) await interaction.followUp(reply);
        else await interaction.reply(reply);
    } catch {
        console.warn("The interaction expired before its Discord limit notice could be sent.");
    }
    return true;
}
