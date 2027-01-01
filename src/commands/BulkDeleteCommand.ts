import { MESSAGE_LIMIT, removeMessages, RemovalDenied } from "../support/RemovalLimits.js";
import { SlashCommandBuilder, ChatInputCommandInteraction, InteractionContextType, MessageFlags, PermissionFlagsBits as P } from "discord.js";
import { GuildHolder } from "../GuildHolder.js";
import { Command } from "../interface/Command.js";
import { replyEphemeral } from "../utils/Util.js";
import { getMoveConvoData, removeMoveConvoData } from "../support/MoveConvoTool.js";

export class BulkDeleteCommand implements Command {
    getID(): string {
        return "deleteconvo";
    }

    getBuilder(_guildHolder: GuildHolder): SlashCommandBuilder {
        const data = new SlashCommandBuilder()
        data.setName(this.getID())
            .setDescription(`Remove up to ${MESSAGE_LIMIT} marked messages. All staff share a ten-minute limit.`)
            .setContexts(InteractionContextType.Guild);
        return data;
    }

    async execute(guildHolder: GuildHolder, interaction: ChatInputCommandInteraction): Promise<void> {
        if (
            !interaction.inGuild()
        ) {
            await replyEphemeral(interaction, 'This command can only be used in a guild channel.')
            return;
        }

        // check perms
        if (!interaction.memberPermissions.has('ManageMessages')) {
            await replyEphemeral(interaction, 'You do not have permission to use this command!');
            return;
        }

        const data = getMoveConvoData(guildHolder.getBot(), interaction.user.id, interaction.channelId);
        if (!data) {
            await replyEphemeral(interaction, 'You have not marked any conversation to delete. Please use the context menu commands to mark the start and end of the conversation first.');
            return;
        }

        if (!data.startMessageId) {
            await replyEphemeral(interaction, 'You have not marked a start message. Please use the context menu command "Mark Convo Start" on a message to mark the start of the conversation.');
            return;
        }

        if (!data.endMessageId) {
            await replyEphemeral(interaction, 'You have not marked an end message. Please use the context menu command "Mark Convo End" on a message to mark the end of the conversation.');
            return;
        }

        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        const guild = guildHolder.getGuild();
        const channel = await guild.channels.fetch(interaction.channelId, { force: true }).catch(() => null);
        const member = await guild.members.fetch({ user: interaction.user.id, force: true }).catch(() => null);
        const access = P.ViewChannel | P.ReadMessageHistory | P.ManageMessages;
        if (!channel || channel.guildId !== guild.id || !channel.isTextBased() || channel.isVoiceBased() ||
            !member || !channel.permissionsFor(member)?.has(access) || !guild.members.me || !channel.permissionsFor(guild.members.me)?.has(access)) {
            await interaction.editReply("We both need Manage Messages and access to read this channel.");
            return;
        }
        const start = BigInt(data.startMessageId), end = BigInt(data.endMessageId);
        if (start > end) {
            await interaction.editReply("Mark the start before the end.");
            return;
        }
        // Read exactly one more than fits, including the last marker. Never truncate a larger selection.
        const page = await channel.messages.fetch({ before: String(end + 1n), limit: MESSAGE_LIMIT + 1, cache: false });
        const selected = [...page.values()].filter(msg => BigInt(msg.id) >= start && BigInt(msg.id) <= end);
        if (selected.length > MESSAGE_LIMIT || !selected.some(m => m.id === String(start)) || !selected.some(m => m.id === String(end))) {
            await interaction.editReply(`Choose at most ${MESSAGE_LIMIT} messages with both markers intact. Nothing was deleted.`);
            return;
        }
        try {
            const removed = await removeMessages(guildHolder, selected);
            removeMoveConvoData(guildHolder.getBot(), interaction.user.id, interaction.channelId);
            await interaction.editReply(`Deleted ${removed} of ${selected.length} marked messages.`);
        } catch (error) {
            await interaction.editReply(error instanceof RemovalDenied ? error.message : "The deletion could not finish. Check the channel.");
        }
    }
}
