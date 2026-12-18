import type { Interaction } from "discord.js";
import { GuildConfigs } from "../config/GuildConfigs.js";
import type { GuildHolder } from "../GuildHolder.js";
import { isAdmin, isEditor } from "../permissions/Permissions.js";

/** Who maintains the guides (decision 89): the archive's editors, admins, and members of the optional maintainer role. */
export function isGuideMaintainer(interaction: Interaction, holder: GuildHolder): boolean {
    if (isAdmin(interaction) || isEditor(interaction, holder)) return true;
    const role = holder.getConfigManager().getConfig(GuildConfigs.GUIDE_MAINTAINER_ROLE_ID);
    if (!role || !interaction.inCachedGuild()) return false;
    return interaction.member.roles.cache.has(role);
}
