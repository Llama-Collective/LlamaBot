import { EmbedBuilder, GuildMember, Message, MessageFlags, Snowflake } from "discord.js";
import { generateText } from "ai";
import { OpenAILanguageModelResponsesOptions } from "@ai-sdk/openai";
import { GuildConfigs } from "../config/GuildConfigs.js";
import type { GuildHolder } from "../GuildHolder.js";
import { Notifier } from "../notify/Notifier.js";
import { routeNotice } from "../notify/NoticePolicy.js";
import type { DiscordAuthor } from "../submissions/Author.js";
import type { UserData } from "../support/UserData.js";
import { areAuthorsSame } from "../utils/AuthorUtils.js";
import { formatRelativeTime, parseThanksLlmResponse, saysThanks, truncateContentForLLM } from "./ThanksText.js";

const THANKS_FOOTER = { text: `Thank a helpful member by saying "thanks" in a reply.` };

/** The reply to someone thanking the bot itself. */
function thankedTheBotEmbed(): EmbedBuilder {
    return new EmbedBuilder()
        .setColor(0x00FF00) // Green color for thank you message
        .setTitle(`Thank you too!`)
        .setDescription(`We appreciate your gratitude, but as a large language model, I am not a person so I cannot give you points.`)
        .setFooter(THANKS_FOOTER);
}

/**
 * The thanks system: a member saying thanks gives a point to the person they thank (found by the AI from the recent
 * conversation), at most once a day per pair; points in the last 30 days earn the helper role.
 */
export class ThanksService {
    constructor(private readonly guildHolder: GuildHolder) { }

    /** Handles a message that may thank someone, when the helper role is set up. The point itself is given in the background. */
    public async handleThanks(message: Message) {
        if (this.guildHolder.getConfigManager().getConfig(GuildConfigs.HELPER_ROLE_ID)) {
            if (saysThanks(message.content)) {

                // check if reference message is from the bot itself
                let skip = false;
                let referencedMessage = null;
                if (message.reference?.messageId) {
                    referencedMessage = await message.channel.messages.fetch(message.reference.messageId).catch(() => null);
                    if (referencedMessage && referencedMessage.author.id === this.guildHolder.getBot().client.user?.id) {
                        skip = true;
                    }
                }
                if (!skip) {
                    this.handleThanksMessage(message, referencedMessage).catch(e => {
                        console.error('Error handling thanks message:', e);
                    });

                }
            }
        }
    }

    public async handleThanksMessage(message: Message, referencedMessage?: Message | null) {
        const config = this.guildHolder.getConfigManager();
        const userManager = this.guildHolder.getUserManager();
        const botId = this.guildHolder.getBot().client.user?.id;
        const thanksSenderID = message.author.id;

        // Check if sender is blacklisted
        const blacklistedUsers = config.getConfig(GuildConfigs.THANKS_BLACKLIST);
        if (blacklistedUsers.some(user => user.id === thanksSenderID)) {
            return;
        }

        let originalMessage = referencedMessage;
        if (!originalMessage && message.reference?.messageId) {
            originalMessage = await message.channel.messages.fetch(message.reference.messageId).catch(() => null);
        }

        let thanksReceiverID: Snowflake | null = null;
        let receiverUsername: string | undefined;

        if (originalMessage) {
            thanksReceiverID = originalMessage.author.id;
            receiverUsername = originalMessage.author.username;

            // Check if the receiver is a bot
            if (originalMessage.author.bot || originalMessage.system) {
                if (originalMessage.author.id === botId && this.speaks(message)) {
                    await Notifier.reply('thanks', message, { embeds: [thankedTheBotEmbed()], flags: [MessageFlags.SuppressNotifications] });
                }
                return;
            }
        }

        // The AI decides who was thanked, even when the message replies to someone.
        const inferredResult = await this.inferThanksRecipient(message);
        if (inferredResult.userId) {
            thanksReceiverID = inferredResult.userId;
            receiverUsername = inferredResult.usernameHint;
        } else {
            return;
        }

        if (!thanksReceiverID) {
            return;
        }

        // Check if the sender and receiver are the same
        if (thanksSenderID === thanksReceiverID) {
            const embed = new EmbedBuilder()
                .setColor(0x00FF00) // Green color for thank you message
                .setTitle(`Good Job!`)
                .setDescription(`Self-appreciation is great, but we won't give you a point for it. :heart:`)
                .setFooter(THANKS_FOOTER);
            if (this.speaks(message)) await Notifier.reply('thanks', message, { embeds: [embed], flags: [MessageFlags.SuppressNotifications] });
            return;
        }

        const receiverMember = await this.guildHolder.getGuild().members.fetch(thanksReceiverID).catch(() => null);
        if (receiverMember?.user.bot) {
            if (receiverMember.id === botId && this.speaks(message)) {
                await Notifier.reply('thanks', message, { embeds: [thankedTheBotEmbed()], flags: [MessageFlags.SuppressNotifications] });
            }
            return;
        }

        // Check if receiver is blacklisted (silently: no reply)
        const blacklistedReceiver = config.getConfig(GuildConfigs.THANKS_BLACKLIST).find(user => user.id === thanksReceiverID);
        if (blacklistedReceiver) {
            return;
        }

        const receiverName = receiverMember?.user.username || receiverUsername || thanksReceiverID;

        // get user data for receiver
        let userData = await userManager.getOrCreateUserData(thanksReceiverID, receiverName);

        // get user data for sender
        let senderData = await userManager.getOrCreateUserData(thanksSenderID, message.author.username);

        // Check if the sender has already thanked the receiver in the last 24 hours (silently: no reply)
        const now = Date.now();
        const minTime = 24 * 60 * 60 * 1000; // 24 hours
        if (userData.thankedBuffer.some(thank => thank.thankedBy === thanksSenderID && now - thank.timestamp < minTime)) {
            return; // Already thanked in the last 24 hours
        }

        // Add the thank you to the buffer
        userData.thankedBuffer.push({
            thankedBy: thanksSenderID,
            timestamp: now,
            channelId: message.channel.id,
            messageId: message.id,
        });

        // Increment the thanked count
        userData.thankedCountTotal++;

        // Update the last thanked timestamp for the sender
        senderData.lastThanked = now;

        await userManager.saveUserData(userData);
        await userManager.saveUserData(senderData);

        // Send a thank you message in the channel
        if (config.getConfig(GuildConfigs.ACKNOWLEDGE_THANKS)) {
            if (this.speaks(message)) {
                const embed = new EmbedBuilder()
                    .setColor(0x00FF00) // Green color for thank you message
                    .setTitle(`Point Received!`)
                    .setDescription(`<@${thanksSenderID}> gave a point to <@${thanksReceiverID}>!`)
                    .setFooter(THANKS_FOOTER);
                await Notifier.reply('thanks', message, { embeds: [embed], flags: [MessageFlags.SuppressNotifications] });
            } else {
                // quietBot: the point is counted and shown with the heart, as where acknowledgements are off.
                await message.react('❤️').catch(() => { /* ignore */ });
            }
            await this.checkHelper(userData).catch(e => {
                console.error('Error checking helper status:', e);
            });
        } else {
            // send heart reaction
            await message.react('❤️').catch(() => { /* ignore */ });
        }
    }

    /**
     * Whether the thanks system may reply in the message's channel: always, unless the archive turned quietBot on
     * (§11.7: points are still counted; nothing is posted, and a point received gets the heart reaction only).
     */
    private speaks(message: Message): boolean {
        return routeNotice(this.guildHolder, 'thanks', message.channelId) === 'post';
    }

    private async inferThanksRecipient(message: Message): Promise<{ userId: Snowflake | null, usernameHint?: string }> {
        const client = this.guildHolder.getBot().models.client();
        if (!client) {
            return { userId: null };
        }

        const channel = message.channel;
        if (!channel.isTextBased()) {
            return { userId: null };
        }

        const fetchedMessages = await channel.messages.fetch({ limit: 20 }).catch(() => null);
        if (!fetchedMessages) {
            return { userId: null };
        }

        const sortedMessages = fetchedMessages.sort((a, b) => a.createdTimestamp - b.createdTimestamp);
        const participants = new Set(sortedMessages.map(msg => msg.author.id));

        const indexMap = new Map<Snowflake, number>();
        const historyLines: string[] = [];

        sortedMessages.forEach(msg => {
            const baseContent = msg.content && msg.content.length > 0 ? msg.content : (msg.attachments.size > 0 ? '[attachment]' : '[no content]');
            const content = truncateContentForLLM(baseContent);
            const marker = msg.id === message.id ? ' (thanks message)' : '';
            const displayName = msg.member?.displayName || msg.author.username;
            const relativeTime = formatRelativeTime(msg.createdTimestamp);
            const replyTo = msg.reference?.messageId ? indexMap.get(msg.reference.messageId) : undefined;
            const action = replyTo !== undefined ? `replied to [${replyTo}]` : 'sent';
            const idx = historyLines.length;
            historyLines.push(`[${idx}] <@${msg.author.id}> (${displayName}) ${action}${marker}: ${content} [${relativeTime}]`);
            indexMap.set(msg.id, idx);
        });

        const history = historyLines.join('\n');

        const systemPrompt = `You are an assistant that gives points to people who help others in a Discord server. If provided conversation is a helpful interaction where one user is thanking another for helping with a request, identify which Discord user was thanked. Always reply with JSON only: {"thanked_user_id": "<id or null>", "reason": "short reason"}. Use null if unsure or if no one was thanked. Use null if it is not appropriate to give a point (e.g., if the conversation is attempting to game the system, or if no help was actually given). Use only user IDs shown in the messages and never invent new ones. Never pick the thanking user (${message.author.id}).`;

        const userPrompt = `Recent messages in the channel from oldest to newest:\n${history}\n\nFigure out who <@${message.author.id}> is thanking in the message marked "(thanks message)". This may be a false positive, so if there is no valid help request being answered, respond with null.`;

        const response = await generateText({
            model: client.model("thanks"),
            system: systemPrompt,
            prompt: userPrompt,
            maxOutputTokens: 800,

            providerOptions: {
                openai: {
                    store: false,
                } satisfies OpenAILanguageModelResponsesOptions
            }
        });

        if (!response.text) {
            return { userId: null };
        }

        const parsed = parseThanksLlmResponse(response.text);
        const candidateId = parsed?.thanked_user_id;
        if (!candidateId || !participants.has(candidateId) || candidateId === message.author.id || candidateId === this.guildHolder.getBot().client.user?.id) {
            return { userId: null };
        }

        const candidateMessage = sortedMessages.find(msg => msg.author.id === candidateId);
        if (candidateMessage?.author.bot || candidateMessage?.system) {
            return { userId: null };
        }

        return { userId: candidateId as Snowflake, usernameHint: candidateMessage?.author.username };
    }

    /** Drops thanks older than 30 days from every member's buffer, and updates the helper role of those that changed. */
    public async purgeThanksBuffer() {
        if (!this.guildHolder.getConfigManager().getConfig(GuildConfigs.HELPER_ROLE_ID)) {
            return;
        }

        const userManager = this.guildHolder.getUserManager();
        const users = await userManager.getAllUserIDs();
        for (const userId of users) {
            const userData = await userManager.getUserData(userId);
            if (!userData) continue;

            // Purge buffer entries older than 30 days
            const thirtyDaysAgo = Date.now() - (30 * 24 * 60 * 60 * 1000);
            const newThanks = userData.thankedBuffer.filter(thank => thank.timestamp >= thirtyDaysAgo);
            const changed = newThanks.length !== userData.thankedBuffer.length;
            userData.thankedBuffer = newThanks;
            // Save updated user data
            await userManager.saveUserData(userData);

            if (changed) {
                await this.checkHelper(userData).catch(e => {
                    console.error(`Error checking helper role for user ${userId}:`, e);
                });
            }
        }

    }

    public async checkAllUsersForHelperRole() {
        const members = await this.guildHolder.getGuild().members.fetch();

        for (const member of members.values()) {
            const userData = await this.guildHolder.getUserManager().getUserData(member.id);
            if (!userData) continue;
            await this.checkHelper(userData, member).catch(e => {
                console.error(`Error checking helper role for user ${member.id}:`, e);
            });
        }

    }

    /** Gives or takes the helper role so it matches the member's points in the last 30 days (and the blacklist). */
    public async checkHelper(userData: UserData, member?: GuildMember) {
        const config = this.guildHolder.getConfigManager();
        const inBlacklist = config.getConfig(GuildConfigs.THANKS_BLACKLIST).some(user => user.id === userData.id);
        const shouldHaveHelperRole = !inBlacklist && !userData.disableRole && userData.thankedBuffer.length >= config.getConfig(GuildConfigs.HELPER_ROLE_THRESHOLD);
        const guild = this.guildHolder.getGuild();
        const helperRoleId = config.getConfig(GuildConfigs.HELPER_ROLE_ID) as Snowflake | undefined;
        if (!helperRoleId) {
            return;
        }

        const helperRole = guild.roles.cache.get(helperRoleId);
        if (!helperRole) {
            console.warn(`Helper role with ID ${helperRoleId} not found in guild ${guild.name}`);
            return;
        }

        member = member || await guild.members.fetch(userData.id).catch(() => undefined);
        if (!member) {
            return;
        }

        const hasHelperRole = member.roles.cache.has(helperRoleId);
        if (shouldHaveHelperRole && !hasHelperRole) {
            await member.roles.add(helperRole).catch(_ => {
                console.error(`[${guild.name}] Error adding helper role to user ${member.user.username}`);
            });
        }
        else if (!shouldHaveHelperRole && hasHelperRole) {
            await member.roles.remove(helperRole).catch(_ => {
                console.error(`[${guild.name}] Error removing helper role from user ${member.user.username}`);
            });
        }

    }

    /**
     * Re-checks the helper role of a blacklisted or un-blacklisted user, when they are a member with user data.
     * A failure is logged.
     */
    public async refreshHelperRole(userId: Snowflake) {
        const member = await this.guildHolder.getGuild().members.fetch(userId || '').catch(() => null);
        if (!member) {
            return;
        }

        const userData = await this.guildHolder.getUserManager().getUserData(member.id);
        if (!userData) {
            return;
        }

        await this.checkHelper(userData, member).catch(e => {
            console.error(`Error checking helper role for user ${userId}:`, e);
        });
    }

    /**
     * Adds a user to the thanks blacklist with the reason (set on the author given).
     * @returns false when the user is already on it (nothing changes).
     */
    public addToBlacklist(author: DiscordAuthor, reason: string): boolean {
        const config = this.guildHolder.getConfigManager();
        const blacklistedUsers = config.getConfig(GuildConfigs.THANKS_BLACKLIST);
        if (blacklistedUsers.some(user => areAuthorsSame(user, author))) {
            return false;
        }

        author.reason = reason; // Add reason to the author object
        blacklistedUsers.push(author);
        config.setConfig(GuildConfigs.THANKS_BLACKLIST, blacklistedUsers);
        return true;
    }

    /** @returns false when the user is not on the thanks blacklist. */
    public removeFromBlacklist(author: DiscordAuthor): boolean {
        const config = this.guildHolder.getConfigManager();
        const blacklistedUsers = config.getConfig(GuildConfigs.THANKS_BLACKLIST);
        const index = blacklistedUsers.findIndex(user => areAuthorsSame(user, author));
        if (index === -1) {
            return false;
        }

        blacklistedUsers.splice(index, 1);
        config.setConfig(GuildConfigs.THANKS_BLACKLIST, blacklistedUsers);
        return true;
    }

    /**
     * Adds points by hand (/debug addthanks): to the total, and to the 30-day buffer when asked, as if thankedBy had
     * thanked them that many times in the channel. Then updates the helper role (a failure is ignored).
     */
    public async addPoints(target: { id: Snowflake; username: string }, amount: number, addToBuffer: boolean, source: { thankedBy: Snowflake; channelId: Snowflake; messageId: Snowflake }) {
        const userData = await this.guildHolder.getUserManager().getOrCreateUserData(target.id, target.username);
        userData.username = target.username;

        const timestamp = Date.now();

        userData.thankedCountTotal += amount;

        if (addToBuffer) {
            for (let i = 0; i < amount; i++) {
                userData.thankedBuffer.push({
                    thankedBy: source.thankedBy,
                    timestamp,
                    channelId: source.channelId,
                    messageId: source.messageId,
                });
            }
        }

        await this.guildHolder.getUserManager().saveUserData(userData);
        await this.checkHelper(userData).catch(() => null);
    }

    /**
     * Removes points by hand (/debug removethanks): from the total (never below 0), and the latest buffer entries when
     * asked. Then updates the helper role (a failure is ignored).
     * @returns null when the user has no data, else the totals before and after and how many buffer entries went.
     */
    public async removePoints(userId: Snowflake, amount: number, trimBuffer: boolean): Promise<{ originalTotal: number; newTotal: number; removedFromBuffer: number } | null> {
        const userData = await this.guildHolder.getUserManager().getUserData(userId);
        if (!userData) {
            return null;
        }

        const originalTotal = userData.thankedCountTotal;
        userData.thankedCountTotal = Math.max(0, userData.thankedCountTotal - amount);

        let removedFromBuffer = 0;
        if (trimBuffer && userData.thankedBuffer.length > 0) {
            removedFromBuffer = Math.min(amount, userData.thankedBuffer.length);
            userData.thankedBuffer.splice(-removedFromBuffer, removedFromBuffer);
        }

        await this.guildHolder.getUserManager().saveUserData(userData);
        await this.checkHelper(userData).catch(() => null);

        return { originalTotal, newTotal: userData.thankedCountTotal, removedFromBuffer };
    }
}
