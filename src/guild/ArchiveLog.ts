import { editMessage } from "../ui/Outbound.js";
import { discordUrl } from "../ui/DiscordLimits.js";
import { MAX_EMBED_CHARS_PER_MESSAGE, MAX_FIELDS, MAX_FIELD_VALUE } from "../review/MessagePacking.js";
import { ChannelType, EmbedBuilder } from "discord.js";
import { card, canIllustrate, clip, color, illustrate } from "../ui/Design.js";
import type { ArchiveEntryData } from "../archive/ArchiveEntry.js";
import { GuildConfigs } from "../config/GuildConfigs.js";
import type { GuildHolder } from "../GuildHolder.js";
import { Notifier } from "../notify/Notifier.js";
import type { PublishCommitMessage } from "../submissions/Publish.js";
import { getAuthorsString } from "../utils/AuthorUtils.js";
import { getChanges } from "../utils/EntryChanges.js";
import { countCharactersInRecord, getEffectiveStyle } from "../utils/MarkdownUtils.js";
import { escapeDiscordString, truncateStringWithEllipsis } from "../utils/StringUtils.js";
import { getPostThumbnailURL } from "./PostThumbnail.js";
import { isFeatureOn } from "../features/Features.js";
import { BotStateConfigs } from "../features/BotState.js";

/** Publishes of one entry within this window are one announcement (decision 82). */
export const ANNOUNCEMENT_MERGE_MS = 30 * 60 * 1000;

/** The archive's log channel (/mwa setupdates): an embed for each entry added, changed or retracted. */
export class ArchiveLog {
    constructor(private readonly guildHolder: GuildHolder) { }

    public async logUpdate(oldEntryData: ArchiveEntryData | undefined, newEntryData: ArchiveEntryData, details?: PublishCommitMessage) {
        const guild = this.guildHolder.getGuild();

        const logChannelId = this.guildHolder.getConfigManager().getConfig(GuildConfigs.LOGS_CHANNEL_ID);
        if (!logChannelId) {
            console.warn('No log channel configured, skipping log message');
            return;
        }

        const logChannel = await guild.channels.fetch(logChannelId);
        if (!logChannel || !logChannel.isTextBased()) {
            console.warn('Log channel not found or not a text channel, skipping log message');
            return;
        }

        const forumChannel = await guild.channels.fetch(newEntryData.post?.forumId || '');
        if (!forumChannel || forumChannel.type !== ChannelType.GuildForum) {
            console.warn('Forum channel not found or not a forum channel, skipping log message');
            return;
        }

        const submissionThread = await guild.channels.fetch(newEntryData.id);
        if (!submissionThread) {
            console.warn('Submission thread not found, skipping log message');
            return;
        }


        const embed = new EmbedBuilder();

        const imageURL = await getPostThumbnailURL(this.guildHolder, newEntryData);
        if (imageURL) {
            embed.setThumbnail(imageURL);
        }

        let messageTitle = null;
        let messageDescription = null;

        if (details?.message) {
            messageTitle = truncateStringWithEllipsis(`${newEntryData.code}: ${details.message}`, 256);
        }

        if (details?.detailedDescription) {
            messageDescription = truncateStringWithEllipsis(`**Name:** ${newEntryData.name}\n${details.detailedDescription}\n[Submission Thread](${submissionThread.url})`, 4000);
        }

        if (!oldEntryData) {
            embed.setTitle(clip(messageTitle ?? `Added ${newEntryData.code} to ${forumChannel.name}`, 256));
            embed.setDescription(messageDescription ?? clip(`**Name:** ${newEntryData.name}\n[Submission Thread](${submissionThread.url})`, 4000));
            if (newEntryData.post?.threadURL && discordUrl(newEntryData.post.threadURL)) embed.setURL(newEntryData.post.threadURL);
            embed.setColor(color.ready);
        } else {
            const changes = getChanges(oldEntryData, newEntryData);
            if (messageTitle) {
                embed.setTitle(clip(messageTitle, 256));
            } else if (changes.code) {
                embed.setTitle(clip(`Moved ${oldEntryData.code} to ${forumChannel.name}`, 256));
            } else if (changes.name) {
                embed.setTitle(clip(`Updated name for ${newEntryData.code} in ${forumChannel.name}`, 256));
            } else if (changes.tags) {
                embed.setTitle(clip(`Updated tags for ${newEntryData.code} in ${forumChannel.name}`, 256));
            } else if (changes.authors) {
                embed.setTitle(clip(`Updated authors for ${newEntryData.code} in ${forumChannel.name}`, 256));
            } else if (changes.endorsers) {
                embed.setTitle(clip(`Updated endorsers for ${newEntryData.code} in ${forumChannel.name}`, 256));
            } else if (changes.images) {
                embed.setTitle(clip(`Updated images for ${newEntryData.code} in ${forumChannel.name}`, 256));
            } else if (changes.attachments) {
                embed.setTitle(clip(`Updated attachments for ${newEntryData.code} in ${forumChannel.name}`, 256));
            } else {

                let changed = false;
                if (changes.records) {
                    for (const [key, change] of Object.entries(changes.records)) {
                        const style = getEffectiveStyle(key, this.guildHolder.getSchemaStyles(), newEntryData.styles);
                        if (change.old && change.new) {
                            embed.setTitle(clip(`Updated ${style.headerText} for ${newEntryData.code} in ${forumChannel.name}`, 256));
                        } else if (change.old) {
                            embed.setTitle(clip(`Removed ${style.headerText} for ${newEntryData.code} in ${forumChannel.name}`, 256));
                        } else if (change.new) {
                            embed.setTitle(clip(`Added ${style.headerText} for ${newEntryData.code} in ${forumChannel.name}`, 256));
                        }
                        changed = true;
                        break;
                    }
                }

                if (!changed) {
                    return; // No significant changes to log
                }
            }

            embed.setDescription(messageDescription ?? clip(`**Name:** ${newEntryData.name}\n[Submission Thread](${submissionThread.url})`, 4000));
            if (newEntryData.post?.threadURL && discordUrl(newEntryData.post.threadURL)) embed.setURL(newEntryData.post.threadURL);

            const fields = [];
            if (changes.code) fields.push({ name: 'Code', value: `*${oldEntryData.code}* → *${newEntryData.code}*` });
            if (changes.name) fields.push({ name: 'Name', value: `*${oldEntryData.name}* → *${newEntryData.name}*` });
            if (changes.authors) fields.push({ name: 'Authors', value: `*${getAuthorsString(oldEntryData.authors)}* → *${getAuthorsString(newEntryData.authors)}*` });
            if (changes.endorsers) fields.push({ name: 'Endorsers', value: `*${getAuthorsString(oldEntryData.endorsers)}* → *${getAuthorsString(newEntryData.endorsers)}*` });
            if (changes.tags) fields.push({ name: 'Tags', value: `*${oldEntryData.tags.map(t => t.name).join(', ')}* → *${newEntryData.tags.map(t => t.name).join(', ')}*` });

            if (changes.records) {
                for (const [key, change] of Object.entries(changes.records)) {
                    const style = getEffectiveStyle(key, this.guildHolder.getSchemaStyles(), newEntryData.styles);
                    if (change.old && change.new) {
                        fields.push({ name: style.headerText, value: `*${countCharactersInRecord(change.old)} characters* → *${countCharactersInRecord(change.new)} characters*` });
                    } else if (change.old) {
                        fields.push({ name: style.headerText, value: `Removed ${countCharactersInRecord(change.old)} characters` });
                    } else if (change.new) {
                        fields.push({ name: style.headerText, value: `Added ${countCharactersInRecord(change.new)} characters` });
                    }
                }
            }

            if (changes.images) fields.push({ name: 'Images', value: `*${oldEntryData.images.length} images* → *${newEntryData.images.length} images*` });
            if (changes.attachments) fields.push({ name: 'Attachments', value: `*${oldEntryData.attachments.map(o => escapeDiscordString(o.name)).join(", ")} attachments* → *${newEntryData.attachments.map(o => escapeDiscordString(o.name)).join(", ")} attachments*` });
            if (!messageDescription) {
                // This log entry is edited in place during the merge window. Leave room for the earlier title.
                let remaining = MAX_EMBED_CHARS_PER_MESSAGE - embed.length - 330;
                const display = [];
                for (const field of fields) {
                    const name = clip(field.name || "Changed",256);
                    const value = clip(field.value,MAX_FIELD_VALUE);
                    if (display.length >= MAX_FIELDS - 1 || remaining - name.length - value.length < 100) break;
                    display.push({name,value});
                    remaining -= name.length + value.length;
                }
                if (fields.length > display.length) display.push({name:"More changes",value:`See the post for ${fields.length-display.length} additional changes.`});
                embed.addFields(display);
            }
            embed.setColor(color.teal);
        }

        embed.setTimestamp();

        // Publishes of one entry within the window become one announcement, edited in place (aiAnnouncements, decision 82).
        if (isFeatureOn(this.guildHolder, "aiAnnouncements")) {
            const state = this.guildHolder.getBotState();
            const log = state.getConfig(BotStateConfigs.ANNOUNCEMENT_LOG);
            const previous = log[newEntryData.id];
            const now = Date.now();
            if (previous && previous.channelId === logChannel.id && now - previous.at < ANNOUNCEMENT_MERGE_MS) {
                const message = await logChannel.messages.fetch(previous.messageId).catch(() => null);
                if (message) {
                    const description = embed.data.description ?? '';
                    const earlier = previous.title && previous.title !== embed.data.title ? `\n\n*Earlier in this update:* ${previous.title}` : '';
                    embed.setDescription(truncateStringWithEllipsis(description + earlier, 4000));
                    await editMessage(message, { embeds: [embed] });
                    log[newEntryData.id] = { ...previous, at: now, title: embed.data.title ?? previous.title };
                    state.setConfig(BotStateConfigs.ANNOUNCEMENT_LOG, log);
                    return;
                }
            }
            const sent = await Notifier.send('archive-log', logChannel, { embeds: [embed] });
            log[newEntryData.id] = { channelId: logChannel.id, messageId: sent.id, at: now, title: embed.data.title ?? '' };
            for (const [id, entry] of Object.entries(log)) if (now - entry.at > ANNOUNCEMENT_MERGE_MS) delete log[id];
            state.setConfig(BotStateConfigs.ANNOUNCEMENT_LOG, log);
            return;
        }

        await Notifier.send('archive-log', logChannel, {
            embeds: [embed],
        });
    }

    public async logRetraction(oldEntryData: ArchiveEntryData, reason: string) {
        const guild = this.guildHolder.getGuild();

        const logChannelId = this.guildHolder.getConfigManager().getConfig(GuildConfigs.LOGS_CHANNEL_ID);
        if (!logChannelId) {
            console.warn('No log channel configured, skipping log message');
            return;
        }

        const logChannel = await guild.channels.fetch(logChannelId);
        if (!logChannel || !logChannel.isTextBased()) {
            console.warn('Log channel not found or not a text channel, skipping log message');
            return;
        }

        const submissionThread = await guild.channels.fetch(oldEntryData.id);
        if (!submissionThread) {
            console.warn('Submission thread not found, skipping log message');
            return;
        }


        const forumChannel = await guild.channels.fetch(oldEntryData.post?.forumId || '');
        if (!forumChannel || forumChannel.type !== ChannelType.GuildForum) {
            console.warn('Forum channel not found or not a forum channel, skipping log message');
            return;
        }

        const embed = card(`${oldEntryData.code} · ${oldEntryData.name}`, "muted")
            .setAuthor({ name: `Retracted from ${forumChannel.name}` }).setURL(submissionThread.url)
            .setDescription(clip(reason.trim() || "No reason was given.", 1500))
            .addFields({ name: "Follow the discussion", value: `[Open the submission](${submissionThread.url})` })
            .setTimestamp();
        await Notifier.send('archive-log', logChannel, await illustrate(embed, "retracted",
            canIllustrate(logChannel.permissionsFor(guild.members.me!))));
    }
}
