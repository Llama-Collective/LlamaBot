import { color } from "../ui/Colors.js";
import { EmbedBuilder, GuildMember, MessageFlags } from "discord.js";
import { GuildConfigs } from "../config/GuildConfigs.js";
import type { GuildHolder } from "../GuildHolder.js";
import { Notifier } from "../notify/Notifier.js";
import { formatAccountAge } from "./AccountAge.js";

/** Alt-account detection: members who joined with a recently created account, noticed in the mod log. */
export class AltAccounts {
    constructor(private readonly guildHolder: GuildHolder) { }

    /**
     * Notes a member who joined with an account younger than the threshold in the mod log (when detection is on, or
     * forced). @returns Whether the member was flagged.
     */
    public async checkAltAccount(member: GuildMember, force: boolean = false): Promise<boolean> {
        const config = this.guildHolder.getConfigManager();
        if (!force && !config.getConfig(GuildConfigs.ALT_ACCOUNT_DETECTION_ENABLED)) return false;
        const modLogChannelId = config.getConfig(GuildConfigs.MOD_LOG_CHANNEL_ID);
        if (!modLogChannelId) return false;

        const threshold = config.getConfig(GuildConfigs.ALT_ACCOUNT_DETECTION_CREATION_THRESHOLD);
        const createdAt = member.user.createdAt;
        const joinedAt = member.joinedAt ?? new Date();
        const accountAge = joinedAt.getTime() - createdAt.getTime();

        if (accountAge < threshold) {
            const modChannel = await this.guildHolder.getGuild().channels.fetch(modLogChannelId).catch(() => null);
            if (!modChannel || !modChannel.isSendable()) return true;

            const embed = new EmbedBuilder()
                .setColor(color.waiting)
                .setTitle('Potential Alt Account Detected')
                .setDescription(`<@${member.id}> joined with a recently created account.`)
                .addFields(
                    { name: 'User', value: `${member.user.tag} (${member.id})`, inline: false },
                    { name: 'Account Created', value: `<t:${Math.floor(createdAt.getTime() / 1000)}:F> (<t:${Math.floor(createdAt.getTime() / 1000)}:R>)`, inline: true },
                    { name: 'Account Age at Join', value: formatAccountAge(accountAge), inline: true }
                )
                .setThumbnail(member.user.displayAvatarURL())
                .setTimestamp();

            await Notifier.send('moderation', modChannel, { embeds: [embed], flags: [MessageFlags.SuppressNotifications] });
            return true;
        }

        return false;
    }

    /** Every member whose account was younger than the threshold when they joined. */
    public async scanMembersForAltAccounts(): Promise<{ total: number; flagged: GuildMember[] }> {
        const threshold = this.guildHolder.getConfigManager().getConfig(GuildConfigs.ALT_ACCOUNT_DETECTION_CREATION_THRESHOLD);
        const members = await this.guildHolder.getGuild().members.fetch();
        const flagged: GuildMember[] = [];

        for (const [, member] of members) {
            const createdAt = member.user.createdAt;
            const joinedAt = member.joinedAt;
            if (!joinedAt) continue;
            const accountAge = joinedAt.getTime() - createdAt.getTime();
            if (accountAge < threshold) {
                flagged.push(member);
            }
        }

        return { total: members.size, flagged };
    }
}
