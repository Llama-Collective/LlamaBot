import type { Interaction } from "discord.js";
import { GuildConfigs } from "../config/GuildConfigs.js";
import type { GuildHolder } from "../GuildHolder.js";
import { isAdmin, isEditor } from "../permissions/Permissions.js";
import type { GuideItem } from "./GuideTypes.js";

/** Who maintains the guides (decision 89): the archive's editors, admins, and members of the optional maintainer role. */
export function isGuideMaintainer(interaction: Interaction, holder: GuildHolder): boolean {
    if (isAdmin(interaction) || isEditor(interaction, holder)) return true;
    const role = holder.getConfigManager().getConfig(GuildConfigs.GUIDE_MAINTAINER_ROLE_ID);
    if (!role || !interaction.inCachedGuild()) return false;
    return interaction.member.roles.cache.has(role);
}

export async function reviewerName(holder: GuildHolder, id: string) {
    const members = holder.getGuild().members;
    const reviewer = members.cache.get(id) ?? await members.fetch(id).catch(() => null);
    return reviewer?.displayName || "a guide maintainer";
}

/** Display names belong on Discord. Keep a stable actor ID in the archive history. */
export async function decisionFooter(holder: GuildHolder, item: GuideItem): Promise<string> {
    if (item.status === "candidate" || item.status === "proposed") return "Expired";
    const action = item.status === "rejected" && item.conflictWith ? "Conflict dismissed"
        : item.status[0].toUpperCase() + item.status.slice(1);
    const decision = item.history.findLast(event => event.action === item.status ||
        (item.status === "accepted" && event.action === "added"));
    if (!decision || decision.by === "agent") return action;
    return `${action} by ${await reviewerName(holder, decision.by)}`;
}
