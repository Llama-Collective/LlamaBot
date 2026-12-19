import { SlashCommandBuilder, ChatInputCommandInteraction, InteractionContextType, MessageFlags } from "discord.js";
import { GuildHolder } from "../GuildHolder.js";
import { Command } from "../interface/Command.js";
import { replyEphemeral } from "../utils/Util.js";
import { togglePreference } from "../preferences/Preferences.js";

export class ToggleHelper implements Command {
    getID(): string {
        return "togglehelper";
    }

    getBuilder(_guildHolder: GuildHolder): SlashCommandBuilder {
        const data = new SlashCommandBuilder()
        data.setName(this.getID())
            .setDescription('Toggle helper role if you have it')
            .setContexts(InteractionContextType.Guild)
        return data;
    }

    async execute(guildHolder: GuildHolder, interaction: ChatInputCommandInteraction): Promise<void> {
        if (
            !interaction.inGuild()
        ) {
            await replyEphemeral(interaction, 'This command can only be used in a guild channel.')
            return;
        }

        const enabled=await togglePreference(guildHolder,interaction.user.id,interaction.user.username,"helper");
        const status = enabled ? 'enabled when earned' : 'disabled';
        await interaction.reply({
            content: `Helper role has been ${status}. Please toggle it again if you change your mind.`,
            flags: [MessageFlags.Ephemeral]
        });
    }

}
