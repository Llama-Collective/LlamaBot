import { SlashCommandBuilder, ChatInputCommandInteraction, InteractionContextType, MessageFlags, ButtonBuilder, ActionRowBuilder } from "discord.js";
import { GuildHolder } from "../GuildHolder.js";
import { Command } from "../interface/Command.js";
import { replyEphemeral } from "../utils/Util.js";
import { getMoveConvoData, saveMoveConvoData } from "../support/MoveConvoTool.js";
import { MoveConvoConfirmButton } from "../components/buttons/MoveConvoConfirmButton.js";
import { MoveConvoCancelButton } from "../components/buttons/MoveConvoCancelButton.js";
import { copyMove, MoveError } from "../support/VerifiedMove.js";
import { JobStopped, withJob } from "../staff/Jobs.js";
import { noPings } from "../staff/Access.js";

export class MoveConvoCommand implements Command {
    getID(): string {
        return "moveconvo";
    }

    getBuilder(_guildHolder: GuildHolder): SlashCommandBuilder {
        const data = new SlashCommandBuilder()
        data.setName(this.getID())
            .setDescription('Copy a marked conversation and verify it before moving the originals')
            .setContexts(InteractionContextType.Guild);
        data.addChannelOption(option =>
            option.setName('destination')
                .setDescription('The destination channel')
                .setRequired(true)
        );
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
            await replyEphemeral(interaction, 'You have not marked any conversation to move. Please use the context menu commands to mark the start and end of the conversation first.');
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

        const destination = interaction.options.getChannel("destination", true).id;
        const user = interaction.user.id;
        const channel = interaction.channelId;
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        try {
            const first = data.startMessageId, last = data.endMessageId;
            delete data.ticket;
            const ticket = await withJob(guildHolder, { kind: "Copy conversation", channel, owner: user },
                job => copyMove(guildHolder, job, user, channel, destination, first, last));
            const current = getMoveConvoData(guildHolder.getBot(), user, channel);
            if (current !== data || current.startMessageId !== first || current.endMessageId !== last) {
                await interaction.editReply("The markers expired or changed. The originals are intact. Check the destination copies.");
                return;
            }
            const row = new ActionRowBuilder<ButtonBuilder>();
            if (!ticket.failed) row.addComponents(new MoveConvoConfirmButton().getBuilder());
            row.addComponents(new MoveConvoCancelButton().getBuilder());
            const text = ticket.failed
                ? `${ticket.failed} messages did not copy completely. All originals will stay in place. You can undo the copies.`
                : "Check the copies. Confirm removes only verified originals. Undo removes the copies while keeping originals.";
            const prompt = await interaction.editReply({
                content: `Copied ${ticket.copies.length - ticket.failed} of ${ticket.copies.length} eligible messages to <#${destination}>. ${text} These buttons expire in 15 minutes.`,
                components: [row], allowedMentions: noPings,
            });
            ticket.prompt = prompt.id;
            data.ticket = ticket;
            saveMoveConvoData(guildHolder.getBot(), data);
        } catch (error) {
            const reason = error instanceof MoveError || error instanceof JobStopped ? error.message : "I couldn’t finish copying the marked messages.";
            await interaction.editReply(`${reason} The originals are intact. Check the destination for any partial copies.`);
        }
    }
}
