import { discordMedia } from "../ui/DiscordLimits.js";
import { color } from "../ui/Colors.js";
import fs from "fs/promises";
import { EmbedBuilder, Message, MessageFlags, PartialMessage } from "discord.js";
import type { GuildHolder } from "../GuildHolder.js";
import { ArchiveComment, getCommentsFilePath, readCommentsFile } from "./ArchiveComments.js";
import { ArchiveRepository } from "./ArchiveRepository.js";
import { ArchiveStore } from "./ArchiveStore.js";
import { IgnoredUpdates } from "./IgnoredUpdates.js";
import { IndexManager } from "./IndexManager.js";
import { errorMessage } from "./GitUtils.js";
import { Notifier } from "../notify/Notifier.js";
import { routeNotice } from "../notify/NoticePolicy.js";
import { AuthorType } from "../submissions/Author.js";
import { getAttachmentsFromMessage, getFileKey, processAttachments } from "../utils/AttachmentUtils.js";
import { getAuthorIconURL, getAuthorName, hasAttachmentNameChanged, truncateStringWithEllipsis } from "../utils/Util.js";
import { safeJoinPath } from "../utils/SafePath.js";
import { writeFileAtomic } from "../utils/AtomicFile.js";

/**
 * Keeps an entry's comments.json (and comment attachments) in step with the messages posted in its archive thread,
 * and tells the submission's channel about each change.
 */
export class ArchiveCommentSync {
    constructor(
        private readonly guildHolder: GuildHolder,
        private readonly repo: ArchiveRepository,
        private readonly store: ArchiveStore,
        private readonly indexManager: IndexManager,
        private readonly ignored: IgnoredUpdates,
    ) { }

    async handlePostOrUpdateMessage(message: Message): Promise<void> {
        const postId = message.channel.id;

        const git = this.repo.getGit();
        if (!git) {
            return;
        }


        const submissionId = await this.indexManager.getSubmissionIDByPostID(postId);
        if (!submissionId || this.ignored.has(submissionId)) {
            return;
        }


        await this.repo.withRepoLock(async () => {
            try {

                const found = await this.store.findEntryBySubmissionId(submissionId);
                if (!found) {
                    throw new Error(`No entry found for submission ID ${submissionId}`);
                }

                const content = message.content;
                const attachments = getAttachmentsFromMessage(message);

                const entryPath = found.entry.getFolderPath();

                const commentsFile = getCommentsFilePath(entryPath);
                let stored: ArchiveComment[] | null;
                try {
                    stored = await readCommentsFile(commentsFile);
                } catch (e) {
                    console.error("Error reading comments file:", e);
                    return;
                }
                if (stored === null) {
                    await writeFileAtomic(commentsFile, JSON.stringify([], null, 2));
                }
                const comments: ArchiveComment[] = stored ?? [];

                // Check if the comment already exists
                const existingCommentIndex = comments.findIndex(c => c.id === message.id);
                const existingComment = existingCommentIndex !== -1 ? comments[existingCommentIndex] : null;

                // Check if things have changed
                if (existingComment && existingComment.content === content && !hasAttachmentNameChanged(existingComment.attachments, attachments)) {
                    // No changes, nothing to do
                    return;
                }

                const commentsAttachmentFolder = safeJoinPath(entryPath, 'comments_attachments');
                if (existingComment && existingComment.attachments.length > 0) {
                    for (const attachment of existingComment.attachments) {
                        const attachmentPath = safeJoinPath(commentsAttachmentFolder, getFileKey(attachment));
                        if (attachment.canDownload && !attachments.some(a => a.id === attachment.id)) {
                            await git.rm(attachmentPath);
                        }
                    }
                }

                if (attachments.length > 0) {
                    try {
                        await fs.mkdir(commentsAttachmentFolder, { recursive: true });
                        await processAttachments(attachments, commentsAttachmentFolder, this.guildHolder.getBot(), false);
                        for (const attachment of attachments) {
                            const attachmentPath = safeJoinPath(commentsAttachmentFolder, getFileKey(attachment));
                            if (attachment.canDownload) {
                                attachment.path = `comments_attachments/${getFileKey(attachment)}`;
                                await git.add(attachmentPath);
                            }
                        }
                    } catch (e: any) {
                        console.error("Error processing attachments:", e);
                    }

                }

                const newComment: ArchiveComment = {
                    id: message.id,
                    sender: {
                        type: AuthorType.DiscordInGuild,
                        id: message.author.id,
                        username: message.author.username,
                        displayName: message.member?.displayName || message.author.username,
                        iconURL: message.author.displayAvatarURL()
                    },
                    content: content,
                    attachments: attachments,
                    timestamp: Date.now()
                }

                if (existingComment) {
                    // Update existing comment
                    comments[existingCommentIndex] = newComment;
                } else {
                    // Add new comment
                    comments.push(newComment);
                }

                found.entry.getData().num_comments = comments.length;
                await found.entry.savePrivate();
                await git.add(found.entry.getDataPath());

                await writeFileAtomic(commentsFile, JSON.stringify(comments, null, 2));
                await git.add(commentsFile);
                await git.add(await this.store.updateEntryReadme(found.entry));

                if (existingComment) {
                    await this.repo.commitStaged(`Updated comment by ${message.member?.displayName} on ${found.entry.getData().code}`);
                } else {
                    await this.repo.commitStaged(`Added ${message.member?.displayName}'s comment to ${found.entry.getData().code}`);
                }

                // check submission
                try {
                    const submission = await this.guildHolder.getSubmissionsManager().getSubmission(submissionId);
                    if (submission) {
                        // send message to the user (quietBot: comments on the archived post are not noted in the thread)
                        const channel = routeNotice(this.guildHolder, 'comments', submission.getId()) === 'post' ? await submission.getSubmissionChannel() : null;
                        if (channel) {



                            const embed = new EmbedBuilder()
                                .setTitle(`Comment ${existingComment ? 'Updated' : 'Added'}`)
                                .setURL(message.url)
                                .setColor(existingComment ? color.waiting : color.ready)
                                .setAuthor({
                                    name: truncateStringWithEllipsis(getAuthorName(newComment.sender) || 'Unknown Author', 256),
                                    iconURL: discordMedia(getAuthorIconURL(newComment.sender)) ? getAuthorIconURL(newComment.sender) : undefined,
                                })
                                .setDescription(truncateStringWithEllipsis(newComment.content || "File upload", 4096))
                                .setTimestamp(newComment.timestamp ? new Date(newComment.timestamp) : undefined);
                            if (newComment.attachments.length > 0) {
                                embed.addFields({
                                    name: 'Attachments',
                                    value: truncateStringWithEllipsis(newComment.attachments.map(a => a.name).join(', '), 1024)
                                });
                            }
                            await Notifier.send('comments', channel, {
                                flags: [MessageFlags.SuppressNotifications],
                                embeds: [embed],
                            }).catch((e) => {
                                console.error("Error notifying submission of comment:", errorMessage(e));
                            });
                        }
                    }
                } catch (e: any) {
                    console.error("Error updating submission:", e.message);
                }

                await this.repo.pushRecorded();
            } catch (e) {
                console.error("Error handling post message:", e);
            }
        });
    }

    async handlePostMessageDelete(message: Message | PartialMessage): Promise<void> {

        const git = this.repo.requireGit();

        const postId = message.channelId;
        const submissionId = await this.indexManager.getSubmissionIDByPostID(postId);
        if (!submissionId || this.ignored.has(submissionId)) {
            return;
        }

        await this.repo.withRepoLock(async () => {
            try {
                const found = await this.store.findEntryBySubmissionId(submissionId);
                if (!found) {
                    return;
                }

                const entryPath = found.entry.getFolderPath();

                const commentsFile = getCommentsFilePath(entryPath);

                const comments: ArchiveComment[] = (await readCommentsFile(commentsFile).catch(() => null)) ?? [];

                const deletedCommentIndex = comments.findIndex(c => c.id === message.id);
                if (deletedCommentIndex === -1) {
                    return;
                }

                const deletedComment = comments[deletedCommentIndex];


                if (deletedComment.attachments.length > 0) {
                    const commentsAttachmentFolder = safeJoinPath(entryPath, 'comments_attachments');
                    for (const attachment of deletedComment.attachments) {
                        const attachmentPath = safeJoinPath(commentsAttachmentFolder, getFileKey(attachment));
                        if (attachment.canDownload) {
                            try {
                                await git.rm(attachmentPath);
                            } catch (e: unknown) {
                            }
                        }
                    }
                }
                comments.splice(deletedCommentIndex, 1);

                // check if there are any attachments left
                const hasAnyAttachmentsLeft = comments.some(c => c.attachments.filter(a => a.canDownload).length > 0);
                if (!hasAnyAttachmentsLeft) {
                    // If no attachments left, delete the comments attachments folder
                    const commentsAttachmentFolder = safeJoinPath(entryPath, 'comments_attachments');
                    // check if folder exists
                    if (await fs.access(commentsAttachmentFolder).then(() => true).catch(() => false)) {

                        for (const file of await fs.readdir(commentsAttachmentFolder)) {
                            const filePath = safeJoinPath(commentsAttachmentFolder, file);
                            const stat = await fs.lstat(filePath);
                            if (stat.isFile()) {
                                await fs.unlink(filePath);
                            }
                        }
                        try {
                            await git.rm(commentsAttachmentFolder);
                        } catch (e: unknown) {
                        }
                    }
                }

                if (comments.length === 0) {
                    // If no comments left, delete the comments file
                    await git.rm(commentsFile);
                } else {
                    await writeFileAtomic(commentsFile, JSON.stringify(comments, null, 2));
                    await git.add(commentsFile);
                }

                found.entry.getData().num_comments = comments.length;
                await found.entry.savePrivate();
                await git.add(found.entry.getDataPath());

                await git.add(await this.store.updateEntryReadme(found.entry));
                await this.repo.commitStaged(`Deleted ${getAuthorName(deletedComment.sender)}'s comment from ${found.entry.getData().code}`);

                // check submission
                try {
                    const submission = await this.guildHolder.getSubmissionsManager().getSubmission(submissionId);
                    if (submission) {
                        // send message to the user (quietBot: comments on the archived post are not noted in the thread)
                        const channel = routeNotice(this.guildHolder, 'comments', submission.getId()) === 'post' ? await submission.getSubmissionChannel() : null;
                        if (channel) {
                            const embed = new EmbedBuilder()
                                .setTitle(`Comment Deleted`)
                                .setColor(color.warning)
                                .setAuthor({
                                    name: truncateStringWithEllipsis(getAuthorName(deletedComment.sender) || 'Unknown Author', 256),
                                    iconURL: discordMedia(getAuthorIconURL(deletedComment.sender)) ? getAuthorIconURL(deletedComment.sender) : undefined,
                                })
                                .setDescription(truncateStringWithEllipsis(deletedComment.content || "File upload", 4096))
                                .setTimestamp();
                            if (deletedComment.attachments.length > 0) {
                                embed.addFields({
                                    name: 'Attachments',
                                    value: truncateStringWithEllipsis(deletedComment.attachments.map(a => a.name).join(', '), 1024)
                                });
                            }
                            await Notifier.send('comments', channel, {
                                flags: [MessageFlags.SuppressNotifications],
                                embeds: [embed]
                            }).catch((e) => {
                                console.error("Error notifying submission of comment deletion:", errorMessage(e));
                            });
                        }
                    }
                } catch (e: any) {
                    console.error("Error updating submission:", e.message);
                }

                await this.repo.pushRecorded();
            } catch (e) {
                console.error("Error handling post message:", e);
            }
        });
    }
}
