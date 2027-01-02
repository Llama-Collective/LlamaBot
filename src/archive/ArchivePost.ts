import { editExactMessage as editMessage } from "../ui/Outbound.js";
import { uploadGroups } from "../ui/UploadGroups.js";
import { MAX_FILES } from "../ui/DiscordLimits.js";
import { MAX_CONTENT } from "../review/MessagePacking.js";
import { discordAttachmentLink } from "../utils/attachments/AttachmentKinds.js";
import { retireOutput } from "../support/RemovalLimits.js";
import fs from "fs/promises";
import { ActionRowBuilder, AttachmentBuilder, ButtonBuilder, EmbedBuilder, ForumThreadChannel, Message, MessageFlags, PermissionFlagsBits, RESTJSONErrorCodes } from "discord.js";
import { card, canIllustrate, color, illustrate } from "../ui/Design.js";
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
import { privateDirectory, removePrivateDirectory, safeJoinPath } from "../utils/SafePath.js";
import { postTestingRecord, publishedTesting } from "../crea/PublishedTesting.js";
import type { CreaRecordSnapshot } from "../crea/CreaRecord.js";
import { testingEnabled } from "../crea/TestingCredits.js";
import { SubmissionConfigs } from "../submissions/SubmissionConfigs.js";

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
    entryFolder?: string,
    testing?: CreaRecordSnapshot | null,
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
                new EmbedBuilder().setTitle('Community links').setDescription(serverLinkMsg).setColor(color.teal)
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
    if (entryFolder && testingEnabled(guildHolder)) {
        // A metadata-only rebuild starts with the archived entry instead of a submission.
        if (testing === undefined) {
            const submission = await guildHolder.getSubmissionsManager().getSubmission(entryData.id);
            const record = submission?.getConfigManager().getConfig(SubmissionConfigs.CREA_RECORD) ?? null;
            testing = await postTestingRecord(guildHolder, entryData.id, record);
        }
        const section = await publishedTesting(guildHolder, entryData, entryFolder, entryPathPart, branchName, testing);
        if (section) {
            const last = messageChunks.at(-1);
            if (last && !last.showEmbed && last.content.length + 2 + section.reserve <= MAX_CONTENT) {
                last.content += "\n\n" + section.text;
            } else {
                messageChunks.push({content: section.text, showEmbed: false, embeds: []});
            }
        }
    }
    if (messageChunks.length) messageChunks[0].report = isFeatureOn(guildHolder, "archiveHealth");
    return messageChunks;
}

/** Edit only our own published chunks. Never sweep a discussion or remove a thread with it. */
export async function retirePost(thread: ForumThreadChannel, post: DiscordPostReference, notice: string, kind: "retracted" | "moved" = "retracted"): Promise<void> {
    if (thread.parentId !== post.forumId || thread.id !== post.threadId || thread.ownerId !== thread.client.user.id) {
        throw new Error("The archive post does not belong to this bot.");
    }
    const starter = await thread.fetchStarterMessage({ force: true });
    if (!starter || starter.author.id !== thread.client.user.id || starter.webhookId) throw new Error("Missing bot post.");
    if (thread.archived) await thread.setArchived(false);
    try {
        const replacement = { content: notice, components: [], attachments: [], embeds: [], allowedMentions: { parse: [] } };
        const permissions = thread.permissionsFor?.(thread.client.user);
        if (kind === "retracted" && permissions?.has(PermissionFlagsBits.EmbedLinks)) {
            const design = await illustrate(card("Post retracted", "muted",
                "This entry is no longer in the archive. You can still read the discussion below."),
                "retracted", canIllustrate(permissions));
            // Published starters suppress previews. Discord can accept an edit but hide the entire notice
            // if that flag is retained. Fall back to text if the response still lacks a visible embed.
            const edited = await editMessage(starter, { ...design, content: "", components: [], flags: [] }).catch(() => null);
            if (!edited || edited.flags.has(MessageFlags.SuppressEmbeds) || !edited.embeds.some(embed => embed.title === "Post retracted")) {
                await editMessage(starter, replacement);
            }
        } else await editMessage(starter, replacement);
        for (const messageId of new Set(post.continuingMessageIds)) {
            if (messageId === starter.id) continue;
            const message = await ownChunk(thread, messageId);
            if (message) await editMessage(message, { ...replacement, content: "See the notice at the start of the thread." });
        }
        const prefix = kind === "retracted" ? "[Retracted]" : "[Moved]";
        await thread.edit({ name: truncateStringWithEllipsis(`${prefix} ${thread.name}`,100), locked: true });
    } finally {
        await thread.setArchived(true);
    }
}

async function ownChunk(thread: ForumThreadChannel, id: string): Promise<Message | null> {
    const message = await thread.messages.fetch(id).catch(error => {
        if (error.code === RESTJSONErrorCodes.UnknownMessage) return null;
        throw error;
    });
    return message && !message.webhookId && message.author.id === thread.client.user.id && message.id !== thread.id ? message : null;
}

async function postStarter(thread: ForumThreadChannel) {
    const message = await thread.fetchStarterMessage();
    if (!message || message.author.id !== thread.client.user.id || message.webhookId) throw new Error("Missing bot post.");
    return message;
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
    const temp_dir = await privateDirectory(safeJoinPath(guildHolder.getGuildFolder(), 'discord-image-temp'), 'post-');

    try {
        const files = await PostEmbed.createImageFiles(entryData, archiveFolderPath, temp_dir, entryPathPart, isGalleryView);
        const initialMessage = await postStarter(thread);
        await editMessage(initialMessage, {
            content: firstChunk.content,
            attachments: [],
            files: files.files,
            allowedMentions: { parse: [] }
        });
    } finally {
        await removePrivateDirectory(temp_dir).catch(() => { });
    }
}

/** Reuse our existing messages and append any extra chunks. Never clear or replay members’ replies. */
export async function writeThreadMessages(
    holder: GuildHolder,
    thread: ForumThreadChannel,
    messageChunks: PostChunk[],
    existingContinuingMessageIds: string[],
    reportStatus: ReportStatus,
): Promise<string[]> {
    const initial = await postStarter(thread);
    if (!messageChunks.length) throw new Error("Missing archive content.");
    await reportStatus("Updating thread contents...");
    const existing: Message[] = [];
    for (const id of new Set(existingContinuingMessageIds)) {
        const message = await ownChunk(thread, id);
        if (message) existing.push(message);
    }
    const ids: string[] = [];
    for (const [i, chunk] of messageChunks.entries()) {
        const payload = {
            content: chunk.content, embeds: chunk.embeds, allowedMentions: { parse: [] },
            components: i === 0 && chunk.report ? [new ActionRowBuilder<ButtonBuilder>().addComponents(new ReportButton().getBuilder())] : [],
        };
        const message = i === 0 ? initial : existing[i - 1];
        const flags = chunk.showEmbed ? 0 : MessageFlags.SuppressEmbeds;
        const saved = message
            ? await editMessage(message, { ...payload, flags: chunk.showEmbed ? [] : [MessageFlags.SuppressEmbeds] })
            : await Notifier.send("publish", thread, { ...payload, flags: flags | MessageFlags.SuppressNotifications });
        if (i > 0) ids.push(saved.id);
    }
    for (const extra of existing.slice(ids.length)) {
        await retireOutput(holder, extra, "See the updated post above.");
    }
    return ids;
}

/**
 * Posts the entry's archived comments into a new thread through a temporary webhook (in each sender's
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

            const uploads: { file: AttachmentBuilder, size:number, link:string }[] = [];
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
                    const stat = await fs.stat(attachmentPath).catch(() => null);
                    if (stat?.isFile()) {
                        const file = new AttachmentBuilder(attachmentPath);
                        file.setName(attachment.name);
                        file.setDescription(attachment.description || '');
                        uploads.push({file, size:stat.size, link:discordAttachmentLink(attachment.url) ?? attachment.name});
                    }
                }
            }

            // Each mirrored comment has a single identity. Keep the complete body and any
            // overflow links with it, reserving one slot for long text when necessary.
            const selected = uploadGroups(uploads).groups[0] ?? [];
            const body = () => [comment.content,...uploads.filter(u=>!selected.includes(u)).map(u=>u.link)].filter(Boolean).join("\n");
            if (selected.length===MAX_FILES && body().length>MAX_CONTENT) selected.pop();
            const commentMessage = await Notifier.webhook('comments', threadWebhook, {
                content: body() || (selected.length ? "" : "Archived comment without text"),
                username: truncateStringWithEllipsis(getAuthorName(author)?.trim() || 'Unknown Author',80),
                avatarURL: getAuthorIconURL(author),
                files: selected.map(upload=>upload.file),
                allowedMentions:{parse:[]},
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
