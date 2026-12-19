import { privateParts } from "../ui/Messages.js";
import { ActionRowBuilder, Interaction, MessageFlags } from 'discord.js'

/**
 * The reply helpers most handlers still use (re-exported from utils/Util.ts). New code answers with
 * answerEphemeral (Reply.ts), which also acknowledges a deferred interaction and turns mentions off.
 */

export async function replyReplace(doUpdate: boolean, interaction: Interaction, content: string, components: ActionRowBuilder<any>[] = []) {
    try {
        if (doUpdate && interaction.isRepliable() && interaction.deferred) {
            return await interaction.editReply({
                content: content,
                components: components,
                embeds: [],
                allowedMentions: { parse: [] }
            })
        } else if ((interaction.isButton() || interaction.isStringSelectMenu()) && doUpdate) {
            return await interaction.update({
                content: content,
                components: components,
                embeds: [],
                allowedMentions: { parse: [] }
            })
        } else if (interaction.isRepliable() && !interaction.replied) {
            await interaction.reply({
                content: content,
                components: components,
                flags: [MessageFlags.SuppressNotifications, MessageFlags.Ephemeral],
                embeds: [],
                allowedMentions: { parse: [] }
            })
        } else if (interaction.isRepliable()) {
            return await interaction.followUp({
                content: content,
                components: components,
                flags: [MessageFlags.SuppressNotifications, MessageFlags.Ephemeral],
                embeds: [],
                allowedMentions: { parse: [] }
            })
        } else {
            throw new Error('Cannot reply to interaction')
        }

    } catch (error: any) {
        console.error('Error replying replace:', error);
    }
}

export async function replyEphemeral(interaction: any, content: string, options = {}) {
    try {
        let result;
        for (const [i, message] of privateParts(content, options).entries()) {
            result = i || interaction.replied || interaction.deferred
                ? await interaction.followUp(message) : await interaction.reply(message);
        }
        return result;
    } catch (error: any) {
        console.error('Error replying ephemeral:', error);
        return null;
    }
}
