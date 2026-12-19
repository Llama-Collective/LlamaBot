import fs from "fs/promises";
import { ActionRowBuilder, AttachmentBuilder, ButtonBuilder, ChannelType, EmbedBuilder, ForumThreadChannel, Guild, Message, MessageFlags } from "discord.js";
import { isFeatureOn } from "../features/Features.js";
import { ReportButton } from "../health/ProblemReport.js";
import type { GuildHolder } from "../GuildHolder.js";
import { ArchiveEntryData, DiscordPostReference } from "./ArchiveEntry.js";
import { ArchiveComment } from "./ArchiveComments.js";
import { PostEmbed } from "../embed/PostEmbed.js";
import { Notifier } from "../notify/Notifier.js";
import { AttachmentSource } from "../submissions/Attachment.js";
import { filterAttachmentsForViewer } from "../utils/AttachmentUtils.js";
import { getDiscordServersFromReferences } from "../utils/ReferenceUtils.js";
import { getAuthorIconURL, getAuthorName, reclassifyAuthors, splitIntoChunks, truncateStringWithEllipsis } from "../utils/Util.js";
import { safeJoinPath } from "../utils/SafePath.js";

/** One message of an archive post: the thread's starter message is the first. */
export type PostChunk = {
    content: string;
    showEmbed: boolean;
    embeds: EmbedBuilder[];
    report?: boolean;
};

/** Reports progress to whoever publishes; never throws. */
export type ReportStatus = (status: string) => Promise<void>;

/**
 * The messages of an entry's post: the description (split at 2,000 characters), the invite links of servers it
 * references, then the attachment list and the attachment viewer links.
 */
export async function buildPostChunks(
    guildHolder: GuildHolder,
    entryData: ArchiveEntryData,
    entryPathPart: string,
    branchName: string,
    uploadMessage: Message | null,
): Promise<PostChunk[]> {
    const message = PostEmbed.createInitialMessage(guildHolder, entryData, entryPathPart);
    const messageChunks: PostChunk[] = splitIntoChunks(message, 2000).map((m) => {
        return {
            content: m,
            showEmbed: false,
            embeds: []
        }
    });

    const serverLinks = getDiscordServersFromReferences([entryData.references, entryData.author_references].flat());
    if (serverLinks.length > 0) {
        const serverLinkMessage: string[] = [];
        serverLinks.forEach((link) => {
            serverLinkMessage.push(`**${link.name}**: ${link.joinURL}`);
        });
        const serverLinkMsg = truncateStringWithEllipsis(serverLinkMessage.join('\n'), 4000);
        messageChunks.push({
            content: '',
            showEmbed: true,
            embeds: [
                new EmbedBuilder().setTitle('Server Invite Links').setDescription(serverLinkMsg).setColor(0x00AE86)
            ]
        });
    }

    const hasAttachments = entryData.attachments.length > 0;
    if (hasAttachments) {
        const attachmentMessageChunks = splitIntoChunks(await PostEmbed.createAttachmentMessage(guildHolder, entryData, branchName, entryPathPart, uploadMessage), 2000);
        attachmentMessageChunks.forEach(c => {
            messageChunks.push({
                content: c,
                showEmbed: false,
                embeds: []
            })
        })

        const filtered = filterAttachmentsForViewer(entryData.attachments);
        if (filtered.length > 0) {
            const viewerChunks = PostEmbed.createAttachmentViewerMessages(filtered, uploadMessage);
            viewerChunks.forEach(c => {
                messageChunks.push({
                    content: c,
                    showEmbed: true,
                    embeds: []
                })
            })
        }
    }
    if (messageChunks.length) messageChunks[0].report = isFeatureOn(guildHolder, "archiveHealth");
    return messageChunks;
}

/**
 * Deletes the thread of a post, if its forum and thread still exist. Returns whether the thread was archived. A
 * failed delete is thrown.
 */
export async function deletePostThread(guild: Guild, post: DiscordPostReference, reason: string): Promise<boolean> {
    let wasArchived = false;
    const publishForumId = post.forumId;
    const publishForum = await guild.channels.fetch(publishForumId).catch(() => null);
    if (publishForum && publishForum.type === ChannelType.GuildForum) {
        const thread = await publishForum.threads.fetch(post.threadId).catch(() => null);
        if (thread) {
            if (thread.archived) {
                wasArchived = true;
            }
            await thread.delete(reason);
        }
    }
    return wasArchived;
}

/** Replaces the starter message's images (and its text with the first chunk). */
export async function setThreadImages(
    guildHolder: GuildHolder,
    archiveFolderPath: string,
    thread: ForumThreadChannel,
    entryData: ArchiveEntryData,
    entryPathPart: string,
    firstChunk: PostChunk,
    isGalleryView: boolean,
): Promise<void> {
    const temp_dir = safeJoinPath(guildHolder.getGuildFolder(), 'discord-image-temp', entryData.id);
    await fs.mkdir(temp_dir, { recursive: true });

    const files = await PostEmbed.createImageFiles(entryData, archiveFolderPath, temp_dir, entryPathPart, isGalleryView);
    const initialMessage = await thread.fetchStarterMessage().catch(() => null);
    if (initialMessage) {
        await initialMessage.edit({
            content: firstChunk.content,
            files: files.files,
            allowedMentions: { parse: [] }
        });
    }

    // delete temp files
    await fs.rm(temp_dir, { recursive: true, force: true }).catch(() => { });
}

/**
 * Writes the chunks into the thread: the starter message holds the first, and one continuing message each of the
 * rest, reusing `continuingMessageIds`. If more messages are needed than exist, every message after the starter is
 * deleted first (so the order stays right) and all are sent again. Returns the continuing message ids and whether
 * the thread was cleared.
 */
export async function writeThreadMessages(
    thread: ForumThreadChannel,
    messageChunks: PostChunk[],
    existingContinuingMessageIds: string[],
    reportStatus: ReportStatus,
): Promise<{ continuingMessageIds: string[], refreshed: boolean }> {
    const initialMessage = await thread.fetchStarterMessage().catch(() => null);
    if (!initialMessage) {
        throw new Error('Initial message not found in thread');
    }

    // Detect if thread needs to be refreshed
    let continuingMessageIds = existingContinuingMessageIds;
    const shouldRefreshThread = (messageChunks.length > 1 + continuingMessageIds.length);
    if (shouldRefreshThread) {
        await reportStatus('Clearing old thread messages...');
        // Delete all previous messages in the thread that are not part of the continuing messages
        for (let i = 0; i < 100; i++) {
            const messages = await thread.messages.fetch({ limit: 100 });
            let deletedCount = 0;
            for (const message of messages.values()) {
                if (message.id !== initialMessage.id) {
                    await message.delete();
                    deletedCount++;
                }
            }
            if (deletedCount === 0) {
                break; // No more messages to delete
            }
        }
        continuingMessageIds = []; // Reset continuing message IDs to force re-creation
    }


    await reportStatus('Updating thread contents...');

    // Delete excess messages if they exist
    if (continuingMessageIds.length > messageChunks.length - 1) {
        const excessMessageIds = continuingMessageIds.slice(messageChunks.length - 1);
        for (const messageId of excessMessageIds) {
            try {
                const messageInstance = await thread.messages.fetch(messageId).catch(() => null);
                if (messageInstance) {
                    await messageInstance.delete();
                }
            } catch (e: any) {
                console.error(`Error deleting message ${messageId} in thread ${thread.id}:`, e.message);
            }
        }
        continuingMessageIds.splice(messageChunks.length - 1); // Keep only the messages that are still needed
    }

    // Create new messages if needed
    for (let i = continuingMessageIds.length; i < messageChunks.length - 1; i++) {
        const message = await Notifier.send('publish', thread, {
            content: 'Pending...',
            flags: [MessageFlags.SuppressEmbeds, MessageFlags.SuppressNotifications],
        });
        continuingMessageIds.push(message.id);
    }

    // Update the initial message with the first chunk
    if (messageChunks.length > 0) {
        await initialMessage.edit({
            content: messageChunks[0].content,
            components: messageChunks[0].report ? [new ActionRowBuilder<ButtonBuilder>().addComponents(new ReportButton().getBuilder())] : [],
            flags: messageChunks[0].showEmbed ? [] : [MessageFlags.SuppressEmbeds],
            embeds: messageChunks[0].embeds,
            allowedMentions: { parse: [] }
        });
    }

    // If there are more chunks, send them as separate messages
    for (let i = 1; i < messageChunks.length; i++) {
        const messageId = continuingMessageIds[i - 1];
        const message = await thread.messages.fetch(messageId).catch(() => null);
        if (!message) {
            throw new Error(`Message with ID ${messageId} not found in thread ${thread.id}`);
        }
        await message.edit({
            content: messageChunks[i].content,
            flags: messageChunks[i].showEmbed ? [] : [MessageFlags.SuppressEmbeds],
            embeds: messageChunks[i].embeds,
            allowedMentions: { parse: [] }
        });
    }

    return { continuingMessageIds, refreshed: shouldRefreshThread };
}

/**
 * Posts the entry's archived comments into a new or cleared thread through a temporary webhook (in each sender's
 * name), records each comment's new message id, then calls `saveComments` before the webhook is deleted.
 */
export async function postCommentsToThread(
    guildHolder: GuildHolder,
    thread: ForumThreadChannel,
    comments: ArchiveComment[],
    entryFolderPath: string,
    reportStatus: ReportStatus,
    saveComments: () => Promise<void>,
): Promise<void> {
    if (comments.length === 0 || !thread.parent) {
        return;
    }
    // make webhook
    await reportStatus('Posting comments to thread');
    const threadWebhook = await thread.parent.createWebhook({
        name: 'LlamaBot Archiver'
    });

    try {
        for (const comment of comments) {
            const author = (await reclassifyAuthors(guildHolder, [comment.sender]))[0];
            comment.sender = author;

            const files: AttachmentBuilder[] = [];
            if (comment.attachments.length > 0) {
                for (const attachment of comment.attachments) {
                    if (!attachment.canDownload || !attachment.path || attachment.contentType === 'discord') {
                        continue; // Skip attachments that cannot be downloaded or have no path
                    }

                    // check if the attachment exists in textAttachments
                    if (attachment.source === AttachmentSource.URLInMessage) {
                        continue; // Skip attachments that are already in the text
                    }

                    const attachmentPath = safeJoinPath(entryFolderPath, attachment.path);
                    if (await fs.access(attachmentPath).then(() => true).catch(() => false)) {
                        const file = new AttachmentBuilder(attachmentPath);
                        file.setName(attachment.name);
                        file.setDescription(attachment.description || '');
                        files.push(file);
                    }
                }
            }

            const commentMessage = await Notifier.webhook('publish', threadWebhook, {
                content: truncateStringWithEllipsis(comment.content, 2000),
                username: getAuthorName(author) || 'Unknown Author',
                avatarURL: getAuthorIconURL(author),
                files: files,
                threadId: thread.id,
                flags: [MessageFlags.SuppressNotifications]
            });
            comment.id = commentMessage.id;
        }
        // Save comments back to the file
        await saveComments();
    } finally {
        await threadWebhook.delete().catch((e) => {
            console.error("Failed to delete comment webhook:", e);
        });
    }
}
