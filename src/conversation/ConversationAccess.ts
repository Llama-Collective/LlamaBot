import { ChannelType, PermissionFlagsBits as P, type ForumChannel, type GuildChannel, type GuildTextBasedChannel, type Message } from "discord.js";
import type { GuildHolder } from "../GuildHolder.js";
import { isFeatureOn } from "../features/Features.js";
import { memberIsStaff } from "../permissions/Permissions.js";
import { ConversationError } from "./ConversationRules.js";

const READ = P.ViewChannel | P.ReadMessageHistory;

function visibility(channel: GuildChannel): string {
    const rules: string[] = [];
    for (const rule of channel.permissionOverwrites.cache.values()) {
        const allow = rule.allow.bitfield & READ;
        const deny = rule.deny.bitfield & READ;
        if (allow || deny) rules.push(`${rule.type}/${rule.id}/${allow}/${deny}`);
    }
    return rules.sort().join(",");
}

/** A public discussion can move into a staff forum. Restricted discussions require the same readers in both places. */
export function compatibleAudience(source: GuildChannel, forum: GuildChannel): boolean {
    if (source.guildId !== forum.guildId || ("nsfw" in source && source.nsfw && !("nsfw" in forum && forum.nsfw))) return false;
    if (source.permissionsFor(source.guild.roles.everyone)?.has(READ) &&
        !source.permissionOverwrites.cache.some(rule => (rule.deny.bitfield & READ) !== 0n)) return true;
    return visibility(source) === visibility(forum);
}

export type ImportSource = GuildTextBasedChannel | ForumChannel;
export type Destination = { forum: ForumChannel; attach: boolean };

/** Check before reading messages and again after the model has run. The staff member must be able to finish the post. */
export async function destinationFor(holder: GuildHolder, message: Message<true>, selected?: ImportSource): Promise<Destination> {
    const guild = holder.getGuild();
    const forumId = holder.getSubmissionsChannelId();
    if (message.guildId !== guild.id || !isFeatureOn(holder, "conversationSubmissions")) {
        throw new ConversationError("Conversation submissions are disabled here.");
    }
    if (message.author.bot || message.webhookId || message.system) throw new ConversationError("Ask from your own Discord account.");
    const member = await guild.members.fetch({ user: message.author.id, force: true }).catch(() => null);
    if (!member || member.id !== message.author.id || member.user.bot || !memberIsStaff(member, holder)) {
        throw new ConversationError("Only editors, moderators and admins can create a submission from chat.");
    }
    const channel = selected ?? message.channel;
    if (channel.guildId !== guild.id || ![ChannelType.GuildText, ChannelType.GuildAnnouncement, ChannelType.PublicThread, ChannelType.AnnouncementThread,
        ...(selected ? [ChannelType.GuildForum] : [])].includes(channel.type)) {
        throw new ConversationError("Choose a text channel or a public thread the submissions forum can read.");
    }
    const sourceId = channel.isThread() ? channel.parentId : channel.id;
    if (!sourceId || !forumId) throw new ConversationError("Set up the submissions forum and check channel access first.");
    const [source, forum] = await Promise.all([
        guild.channels.fetch(sourceId, { force: true }), guild.channels.fetch(forumId, { force: true }),
    ]);
    const bot = guild.members.me;
    if (!source || source.isThread() || !forum || forum.type !== ChannelType.GuildForum || !bot ||
        !source.permissionsFor(member)?.has(READ) || !source.permissionsFor(bot)?.has(READ)) {
        throw new ConversationError("Check that I can read the conversation and find the submissions forum.");
    }
    if (!compatibleAudience(source, forum)) {
        throw new ConversationError("This conversation has different access restrictions. I can’t share it in the submissions forum.");
    }
    if (selected) {
        if (sourceId === forumId && (selected.id !== message.channelId || !selected.isThread())) {
            throw new ConversationError("Choose a source outside the submissions forum. I won’t import my own output.");
        }
        if (channel.isThread() && (!channel.permissionsFor(member)?.has(READ) || !channel.permissionsFor(bot)?.has(READ))) {
            throw new ConversationError("We both need access to the source thread.");
        }
        const response = await guild.channels.fetch(message.channelId, { force: true });
        const audience = response?.isThread() ? await guild.channels.fetch(response.parentId!, { force: true }) : response;
        if (!response || !audience || audience.isThread() || response.guildId !== guild.id ||
            !response.permissionsFor(member)?.has(READ) || !response.permissionsFor(bot)?.has(READ | (response.isThread() ? P.SendMessagesInThreads : P.SendMessages)) ||
            !compatibleAudience(source, audience) || response.type === ChannelType.PrivateThread) {
            throw new ConversationError("Choose a discussion where we can safely preview this archive together.");
        }
    }
    const permissions = forum.permissionsFor(bot);
    if (!forum.permissionsFor(member)?.has(READ | P.SendMessagesInThreads) ||
        !permissions?.has(READ | P.SendMessages | P.SendMessagesInThreads | P.EmbedLinks)) {
        throw new ConversationError("We both need access to read and write in the submissions forum.");
    }
    return { forum, attach: permissions.has(P.AttachFiles) };
}
