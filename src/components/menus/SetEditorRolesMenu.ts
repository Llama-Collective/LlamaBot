import { defaultIds } from "./PickerPages.js";
import { RoleSelectMenuBuilder, RoleSelectMenuInteraction } from "discord.js";
import { GuildHolder } from "../../GuildHolder.js";
import { Menu } from "../../interface/Menu.js";
import { isAdmin, replyEphemeral } from "../../utils/Util.js";
import { GuildConfigs } from "../../config/GuildConfigs.js";
import { CustomIds } from "../CustomIds.js";

export class SetEditorRolesMenu implements Menu {
    readonly customId = CustomIds.setEditorRolesMenu;

    getID(): string {
        return this.customId.id;
    }

    async getBuilder(guildHolder: GuildHolder): Promise<RoleSelectMenuBuilder> {
        const guild = guildHolder.getGuild();
        const roles = (await guild.roles.fetch());

        const currentRoles = guildHolder.getConfigManager().getConfig(GuildConfigs.EDITOR_ROLE_IDS) || [];
        return new RoleSelectMenuBuilder()
            .setCustomId(this.customId.write())
            .setMinValues(0)
            .setMaxValues(Math.max(1, Math.min(25, roles.size)))
            .setPlaceholder('Select editor roles')
            .setDefaultRoles(defaultIds(currentRoles, id => roles.has(id)))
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
        
        guildHolder.getConfigManager().setConfig(GuildConfigs.EDITOR_ROLE_IDS, roles.map(role => role.id));
        guildHolder.getEditorRotation().reconcile().catch(error => console.error("Could not recheck editor assignments:", error));
        interaction.reply({
            content: `<@${interaction.user.id}> Modified the editor roles to: ${roles.map(role => role.name).join(', ')}`,
        });
    }

}
