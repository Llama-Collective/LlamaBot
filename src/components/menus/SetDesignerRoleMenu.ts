import { RoleSelectMenuBuilder, RoleSelectMenuInteraction } from "discord.js";
import { GuildHolder } from "../../GuildHolder.js";
import { Menu } from "../../interface/Menu.js";
import { isAdmin, replyEphemeral } from "../../utils/Util.js";
import { GuildConfigs } from "../../config/GuildConfigs.js";
import { CustomIds } from "../CustomIds.js";

export class SetDesignerRoleMenu implements Menu {
    readonly customId = CustomIds.setDesignerRoleMenu;

    getID(): string {
        return this.customId.id;
    }

    async getBuilder(guildHolder: GuildHolder): Promise<RoleSelectMenuBuilder> {
        const currentRole = guildHolder.getConfigManager().getConfig(GuildConfigs.DESIGNER_ROLE_ID);
        return new RoleSelectMenuBuilder()
            .setCustomId(this.customId.write())
            .setMinValues(0)
            .setMaxValues(1)
            .setPlaceholder('Select designer role')
            .setDefaultRoles(currentRole ? [currentRole] : [])
    }
    async execute(guildHolder: GuildHolder, interaction: RoleSelectMenuInteraction): Promise<void> {
        if (
            !isAdmin(interaction)
        ) {
            replyEphemeral(interaction, 'You do not have permission to use this!')
            return
        }

        const selectedRoles = interaction.values;
        const guild = guildHolder.getGuild();
        const roles = (await guild.roles.fetch()).filter(role => selectedRoles.includes(role.id));
        
        guildHolder.getConfigManager().setConfig(GuildConfigs.DESIGNER_ROLE_ID, roles.first()?.id || '');
        interaction.reply({
            content: `<@${interaction.user.id}> Modified the designer role to: ${roles.first()?.name || 'None'}`,
        });
    }

}