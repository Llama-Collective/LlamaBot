import { compatibleAudience } from "../conversation/ConversationAccess.js";
import { ChannelType, PermissionFlagsBits as P, type GuildMember, type Message } from "discord.js";
import type { GuildHolder } from "../GuildHolder.js";
import { memberIsStaff } from "../permissions/Permissions.js";
import { explicitlyMentions } from "../guild/ChatStart.js";

export const noPings = { parse: [] as never[], repliedUser: false };

/** A real mention, outside quoted text and code. Never treat a reply's implicit ping as an instruction. */
export function addressed(message: Message<true>): string | null {
    const content = message.content.trim();
    const botId = message.client.user.id, role = message.guild.members.me?.roles.botRole?.id;
    if (!explicitlyMentions(content, botId, role) || /^[>\x60!\/]/.test(content)) return null;
    const tags = [`<@${botId}>`, `<@!${botId}>`, ...(role ? [`<@&${role}>`] : [])];
    const line = content.replace(/^(?:hey|hello|hi)[ ,]+/i, "");
    const mention = tags.find(token => line.startsWith(token) || line.endsWith(token));
    if (!mention) return null;
    const body = line.startsWith(mention) ? line.slice(mention.length) : line.slice(0, -mention.length);
    return body.replace(/^[\s,!:—-]+/, "").trim();
}

export async function freshStaff(holder: GuildHolder, user: string): Promise<GuildMember | null> {
    const member = await holder.getGuild().members.fetch({ user, force: true }).catch(() => null);
    return member && member.id === user && !member.user.bot && memberIsStaff(member, holder) ? member : null;
}

export const manager = (member: GuildMember) => member.permissions.has(P.ManageMessages);
export const admin = (member: GuildMember) => member.permissions.has(P.Administrator);

export async function canRead(holder: GuildHolder, member: GuildMember, channelId: string): Promise<boolean> {
    const channel = await holder.getGuild().channels.fetch(channelId).catch(() => null);
    return !!channel && channel.guildId === holder.getGuildId() &&
        (!channel.isThread() || channel.type !== ChannelType.PrivateThread || channel.members.cache.has(member.id) || member.permissions.has(P.ManageThreads)) &&
        !!channel.permissionsFor(member)?.has(P.ViewChannel | P.ReadMessageHistory);
}

/** Sharing a thread in its own room is safe. Otherwise compare the source and destination audiences,
 * including the parent forums and the private-thread boundary. A member's own access is not enough. */
export async function mayShare(holder:GuildHolder, sourceId:string, where:string) {
    if (sourceId === where) return true;
    const guild = holder.getGuild();
    const channel = (id:string) => guild.channels.fetch(id,{force:true}).catch(() => null);
    const [original, destination] = await Promise.all([channel(sourceId),channel(where)]);
    if (!original || !destination || original.guildId !== holder.getGuildId() || destination.guildId !== holder.getGuildId() ||
        original.type === ChannelType.PrivateThread) return false;
    const source = original.isThread() ? original.parentId && await channel(original.parentId) : original;
    const room = destination.isThread() ? destination.parentId && await channel(destination.parentId) : destination;
    if (!source || !room || source.isThread() || room.isThread() || source.guildId !== room.guildId) return false;
    if (source.id === room.id) return true;
    if (!source.permissionOverwrites?.cache || !room.permissionOverwrites?.cache || !guild.roles?.everyone) return false;
    return compatibleAudience(source,room);
}
