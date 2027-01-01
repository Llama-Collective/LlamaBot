import { withOpenThread } from "../guild/ThreadArchive.js";
import { MAX_APPLIED_TAGS, MAX_THREAD_NAME } from "../ui/DiscordLimits.js";
import { retireOutput } from "../support/RemovalLimits.js";
import fs from "fs/promises";
import { ChannelType, ForumLayoutType, GuildTextBasedChannel, MessageFlags, RESTJSONErrorCodes, Snowflake } from "discord.js";
import type { GuildHolder } from "../GuildHolder.js";
import { ArchiveChannel, ArchiveEntryReference } from "./ArchiveChannel.js";
import { ArchiveEntry, ArchiveEntryData, entryHistory, entryTimes } from "./ArchiveEntry.js";
import { ArchiveComment, getCommentsFilePath, readCommentsFile } from "./ArchiveComments.js";
import { ArchiveRepository } from "./ArchiveRepository.js";
import { ArchiveSearchIndex } from "./ArchiveSearchIndex.js";
import { ArchiveStore } from "./ArchiveStore.js";
import { buildPostChunks, retirePost, postCommentsToThread, ReportStatus, setThreadImages, writeThreadMessages } from "./ArchivePost.js";
import { DictionaryManager } from "./DictionaryManager.js";
import { IgnoredUpdates } from "./IgnoredUpdates.js";
import { IndexManager } from "./IndexManager.js";
import { PostEmbed } from "../embed/PostEmbed.js";
import { Notifier } from "../notify/Notifier.js";
import type { Submission } from "../submissions/Submission.js";
import { SubmissionConfigs } from "../submissions/SubmissionConfigs.js";
import { PublishCommitMessage } from "../submissions/Publish.js";
import { analyzeAttachments, deduplicateAttachmentNames, getFileKey, splitFileName } from "../utils/AttachmentUtils.js";
import { ReferenceType, tagReferencesInAcknowledgements, tagReferencesInSubmissionRecords } from "../utils/ReferenceUtils.js";
import { deepClone, escapeString, generateCommitMessage, mergeTwoArraysUnique, reclassifyAuthors, splitCode, truncateStringWithEllipsis } from "../utils/Util.js";
import { fileLeaf, managedDirectory, mediaPath, safeJoinPath } from "../utils/SafePath.js";
import { copyManagedFile, writeFileAtomic } from "../utils/AtomicFile.js";
import { isFeatureOn } from "../features/Features.js";
import { addHealthFields } from "../health/EntryHealth.js";
import { prepareFigures, saveFigures, type PreparedFigures } from "../health/Figures.js";

export interface AddOrUpdateEntryOptions {
    forceNew?: boolean;
    reprocessImages?: boolean;
    reanalyzeAttachments?: boolean;
    forceAttachmentUpload?: boolean;
    /** Provided only for a publish from a submission. Maintenance rewrites reuse the entry's existing copies. */
    preparedFigures?: PreparedFigures | null;
    /** The submission transaction retires its old upload once the replacement is committed. */
    deferUploadRetirement?: boolean;
}

/** Puts files into the entry's folder before it is saved (a submission's images and attachments, or nothing). */
export type MoveAttachments = (entryData: ArchiveEntryData, imageFolder: string, attachmentFolder: string) => Promise<void>;

export type EntryUpdate = { oldEntryData?: ArchiveEntryData, newEntryData: ArchiveEntryData };

/** Copies an entry's post, past threads and reserved codes into its submission (the post is cleared if removed). */
export function updateSubmissionFromEntryData(submission: Submission, entryData?: ArchiveEntryData, removed: boolean = false): void {
    const submissionConfig = submission.getConfigManager();
    submissionConfig.setConfig(SubmissionConfigs.POST, removed ? null : (entryData?.post || null));
    const history = entryHistory(entryData);
    const pastThreadsSubmission = submissionConfig.getConfig(SubmissionConfigs.PAST_POST_THREAD_IDS);
    const merged = mergeTwoArraysUnique(pastThreadsSubmission, history.threads);
    submissionConfig.setConfig(SubmissionConfigs.PAST_POST_THREAD_IDS, merged);
    const pastReservedCodes = submissionConfig.getConfig(SubmissionConfigs.RESERVED_CODES);
    const mergedCodes = mergeTwoArraysUnique(pastReservedCodes, history.codes);
    submissionConfig.setConfig(SubmissionConfigs.RESERVED_CODES, mergedCodes);
}

/** Only a confirmed deletion authorizes a replacement. A network or API failure must leave the post alone. */
async function existingDiscordItem<T>(lookup: Promise<T | null>, missing: RESTJSONErrorCodes): Promise<T | null> {
    try {
        const item = await lookup;
        if (!item) throw new Error("Discord could not confirm whether the previous post still exists.");
        return item;
    } catch (error) {
        if ((error as { code?: number } | null)?.code === missing) return null;
        throw error;
    }
}

function sameUploads(previous: ArchiveEntryData, next: ArchiveEntryData): boolean {
    // Order affects which files fit in the one upload message. Optimization can change bytes in place.
    const files = previous.attachments.filter(file => file.canDownload);
    const wanted = next.attachments.filter(file => file.canDownload);
    return previous.code === next.code && files.length === wanted.length && files.every((file, i) => {
        const other = wanted[i];
        return file.id === other.id && file.name === other.name && file.hash === other.hash &&
            file.size === other.size && file.description === other.description;
    });
}

async function retirePreviousUpload(holder: GuildHolder, channel: GuildTextBasedChannel, update: EntryUpdate) {
    const old = update.oldEntryData?.post?.uploadMessageId;
    if (!old || old === update.newEntryData.post?.uploadMessageId) return;
    try {
        const message = await existingDiscordItem(channel.messages.fetch(old), RESTJSONErrorCodes.UnknownMessage);
        if (!message) return;
        const retire = () => retireOutput(holder, message, "This upload has been superseded.");
        if (channel.isThread()) await withOpenThread(channel, retire);
        else await retire();
    } catch (error) {
        console.warn("Could not retire the superseded archive upload:", error);
    }
}

/** Publishes and republishes entries: their files in the repository and their post in the archive forum. */
export class EntryPublisher {
    constructor(
        private readonly guildHolder: GuildHolder,
        private readonly folderPath: string,
        private readonly repo: ArchiveRepository,
        private readonly store: ArchiveStore,
        private readonly searchIndex: ArchiveSearchIndex,
        private readonly dictionaryManager: DictionaryManager,
        private readonly indexManager: IndexManager,
        private readonly ignored: IgnoredUpdates,
    ) { }

    /** Publishes a submission's current revision and commits and pushes it. Takes the repository lock. */
    async addOrUpdateEntryFromSubmission(
        submission: Submission,
        forceNew: boolean,
        reprocessImages: boolean,
        details?: PublishCommitMessage,
        statusCallback?: (status: string) => Promise<void>
    ): Promise<EntryUpdate> {

        this.repo.requireGit();

        const archiveChannelId = submission.getConfigManager().getConfig(SubmissionConfigs.ARCHIVE_CHANNEL_ID);
        if (!archiveChannelId) {
            throw new Error("Submission does not have an archive channel set");
        }

        const archiveChannel = await this.guildHolder.getGuild().channels.fetch(archiveChannelId);
        if (!archiveChannel || archiveChannel.type !== ChannelType.GuildForum) {
            throw new Error("Archive channel not a valid forum channel");
        }

        const archiveChannelRef = (await this.store.getChannelReferences()).find(c => c.id === archiveChannelId);
        if (!archiveChannelRef) {
            throw new Error("Archive channel reference not found");
        }

        const figures = await prepareFigures(submission).catch(error => {
            console.warn(`Could not collect figures for ${submission.getId()}:`, error instanceof Error ? error.message : "unknown error");
            return null;
        });
        return this.repo.withRepoLock(async () => {
            let submissionChannel: GuildTextBasedChannel | null = null;
            let entryData: ArchiveEntryData | null = null;
            const channelPath = safeJoinPath(this.folderPath, archiveChannelRef.path);
            const archiveChannelData = await ArchiveChannel.requireFromFolder(channelPath);


            // Find old entry if it exists
            const reservedCodes = submission.getConfigManager().getConfig(SubmissionConfigs.RESERVED_CODES);
            // check reserved codes
            let newCode = '';
            for (const code of reservedCodes) {
                // get channel code XXX001
                const { channelCode } = splitCode(code);
                if (channelCode === archiveChannelRef.code) {
                    // If the code is reserved, use it
                    newCode = code;

                    if (!archiveChannelData.getData().entries.find(e => e.code === newCode && submission.getId() !== e.id)) {
                        break;
                    }
                }
            }

            if (!newCode) {
                // If no reserved code was found, generate a new code
                newCode = archiveChannelRef.code + (++archiveChannelData.getData().currentCodeId).toString().padStart(3, '0');
            }

            // Check if the code already exists in the channel
            for (let i = 0; i < archiveChannelData.getData().entries.length; i++) {
                const existingCodeEntry = archiveChannelData.getData().entries.find(e => e.code === newCode);
                if (existingCodeEntry && submission.getId() !== existingCodeEntry.id) {
                    newCode = archiveChannelRef.code + (++archiveChannelData.getData().currentCodeId).toString().padStart(3, '0');
                } else {
                    break; // Found a unique code
                }
            }

            await archiveChannelData.savePrivate();

            // Add the new code to the reserved codes if it doesn't already exist
            if (!reservedCodes.includes(newCode)) {
                reservedCodes.push(newCode);
                submission.getConfigManager().setConfig(SubmissionConfigs.RESERVED_CODES, reservedCodes);
            }

            const revisionReference = submission.getRevisionsManager().getCurrentRevision();
            if (!revisionReference) {
                throw new Error("Submission has no draft");
            }
            const revision = await submission.getRevisionsManager().getRevisionById(revisionReference.id);
            if (!revision) {
                throw new Error("Submission draft not found");
            }

            submissionChannel = await submission.getSubmissionChannel(true);
            if (!submissionChannel) {
                throw new Error("Submission channel not found");
            }

            const config = submission.getConfigManager();

            config.setConfig(SubmissionConfigs.NAME, submissionChannel.name);

            const pastPostThreadIds = config.getConfig(SubmissionConfigs.PAST_POST_THREAD_IDS);
            const oldRef = submission.getConfigManager().getConfig(SubmissionConfigs.AUTHORS_REFERENCES);
            const authors = await reclassifyAuthors(this.guildHolder, config.getConfig(SubmissionConfigs.AUTHORS) || []);
            const now = Date.now();

            entryData = deepClone({
                id: submission.getId(),
                name: config.getConfig(SubmissionConfigs.NAME),
                code: newCode,

                reservedCodes: reservedCodes,
                pastPostThreadIds: pastPostThreadIds,

                authors: authors,
                endorsers: await reclassifyAuthors(this.guildHolder, config.getConfig(SubmissionConfigs.ENDORSERS)),
                tags: config.getConfig(SubmissionConfigs.TAGS) || [],
                images: deduplicateAttachmentNames(submission.getConfigManager().getConfig(SubmissionConfigs.IMAGES) || [], '', 'png'),
                attachments: deduplicateAttachmentNames(submission.getConfigManager().getConfig(SubmissionConfigs.ATTACHMENTS) || [], `${newCode}_`),
                records: revision.records,
                styles: revision.styles,
                references: await tagReferencesInSubmissionRecords(revision.records, revision.references, this.guildHolder, submission.getId()),
                author_references: await tagReferencesInAcknowledgements(authors, oldRef, this.guildHolder, submission.getId()),
                updatedAt: now,
                archivedAt: now,
                num_comments: 0,
                post: undefined
            });


            const availableTags = archiveChannel.availableTags;

            // Ensure all tags exist in the forum channel
            const newTags = [];
            for (const tag of entryData.tags) {
                let match = availableTags.find(t => t.id === tag.id);
                if (match && match.name === tag.name) {
                    newTags.push(tag);
                    continue;
                }

                let nameMatch = availableTags.find(t => t.name === tag.name);
                if (nameMatch) {
                    newTags.push({ id: nameMatch.id, name: nameMatch.name });
                }
                // ignore if not found
            }

            entryData.tags = newTags;
            addHealthFields(this.guildHolder, submission, entryData);


            for (const ref of revision.references) {
                if (ref.type === ReferenceType.DICTIONARY_TERM) {
                    const item = await this.dictionaryManager.getEntry(ref.id);
                    if (!item) continue;
                    if (!item.referencedBy.some(r => r === entryData?.code)) {
                        item.referencedBy.push(entryData.code);
                        // sort referencedBy
                        item.referencedBy.sort();
                        await this.dictionaryManager.saveEntry(item).catch(() => { });
                        await this.dictionaryManager.updateStatusMessage(item).catch(() => { });
                    }
                }
            }

            if (!submissionChannel || !entryData) {
                throw new Error("Failed to get submission channel or entry data");
            }
            const result = await this.addOrUpdateEntryFromData(entryData, archiveChannelId, {
                forceNew,
                reprocessImages,
                preparedFigures: figures,
                deferUploadRetirement: true,
            }, async (entryData, imageFolder, attachmentFolder) => {
                // remove all images and attachments that exist in the folder.

                // remove existing files
                await fs.rm(imageFolder, { recursive: true, force: true });
                await fs.rm(attachmentFolder, { recursive: true, force: true });

                await managedDirectory(imageFolder);
                await managedDirectory(attachmentFolder);

                // Copy over all attachments and images
                for (const image of entryData.images) {
                    if (!image.path) continue;
                    const sourcePath = mediaPath(submission.getProcessedImagesFolder(), image.path);
                    const newBaseName = escapeString(splitFileName(image.name).basename);
                    const destPath = mediaPath(imageFolder, `${newBaseName}.png`);
                    await copyManagedFile(sourcePath, destPath);
                    image.path = `images/${newBaseName}.png`;
                }

                for (const attachment of entryData.attachments) {
                    if (!attachment.path) continue;
                    const sourcePath = mediaPath(submission.getAttachmentFolder(), attachment.path);

                    const { basename, ext } = splitFileName(attachment.name);

                    const escapedName = escapeString(basename);
                    const escapedExt = ext ? `.${escapeString(ext)}` : '';
                    const newKey = `${escapedName}${escapedExt}`;

                    const destPath = mediaPath(attachmentFolder, newKey);
                    attachment.path = `attachments/${newKey}`;

                    if (!attachment.canDownload) {
                        await writeFileAtomic(destPath, attachment.url || '');
                    } else {
                        await copyManagedFile(sourcePath, destPath);
                    }
                }

            }, statusCallback);

            const newEntryData = result.newEntryData;
            const oldEntryData = result.oldEntryData;

            await this.searchIndex.build();

            let commitMessage = '';
            if (oldEntryData) {
                commitMessage = `${newEntryData.code}: ${generateCommitMessage(oldEntryData, newEntryData)}`;
            } else {
                commitMessage = `Added entry ${newEntryData.name} (${newEntryData.code}) to channel ${archiveChannelData.getData().name} (${archiveChannelData.getData().code})`;
            }

            if (details) {
                if (details.message) {
                    commitMessage = `${newEntryData.code}: ${details.message}`;
                }

                if (details.detailedDescription) {
                    commitMessage += `\n\n${details.detailedDescription}`;
                }
            }

            await this.repo.commitAndPush(commitMessage);
            await retirePreviousUpload(this.guildHolder, submissionChannel, result);
            const old = oldEntryData?.post, current = newEntryData.post;
            if (old?.threadId && current?.threadId && old.threadId !== current.threadId) {
                const guild = this.guildHolder.getGuild();
                const forum = await guild.channels.fetch(old.forumId).catch(() => null);
                if (forum?.type === ChannelType.GuildForum) {
                    const previous = await forum.threads.fetch(old.threadId).catch(() => null);
                    if (previous) await retirePost(previous, old, `This entry moved to ${current.threadURL}. The discussion is preserved.`, "moved")
                        .catch(error => console.error("Could not mark the previous post as moved:", error));
                }
            }
            return result;
        }).finally(async () => {
            if (figures) await fs.rm(figures.folder, { recursive: true, force: true }).catch(error => console.warn("Figure cleanup failed:", error));
        });
    }

    /**
     * Writes an entry, updates its Discord post and stages the changes (and cross-reference rewrites in other
     * entries). Requires the repository lock; the caller's transaction commits. Updates from the entry's own Discord
     * events are ignored while it runs, however it ends.
     */
    async addOrUpdateEntryFromData(
        newEntryData: ArchiveEntryData,
        archiveChannelId: Snowflake,
        options: AddOrUpdateEntryOptions,
        moveAttachments: MoveAttachments,
        statusCallback: (status: string) => Promise<void> | void = () => { }
    ): Promise<EntryUpdate> {
        this.repo.assertLockHeld('RepositoryManager.addOrUpdateEntryFromData');
        const entryId = newEntryData.id;
        this.ignored.add(entryId);
        try {
            return await this.addOrUpdateEntryFromDataLocked(newEntryData, archiveChannelId, options, moveAttachments, statusCallback);
        } catch (e) {
            // On success the entry stops being ignored once its files are staged, before the cross-reference updates.
            this.ignored.remove(entryId);
            throw e;
        }
    }

    private async addOrUpdateEntryFromDataLocked(
        newEntryData: ArchiveEntryData,
        archiveChannelId: Snowflake,
        options: AddOrUpdateEntryOptions,
        moveAttachments: MoveAttachments,
        statusCallback: (status: string) => Promise<void> | void
    ): Promise<EntryUpdate> {
        const guildHolder = this.guildHolder;
        const {
            forceNew = false,
            reprocessImages = false,
            reanalyzeAttachments = false,
            forceAttachmentUpload = false
        } = options;
        // clone entryData
        newEntryData = deepClone(newEntryData);

        const git = this.repo.requireGit();

        const reportStatus: ReportStatus = async (status: string) => {
            try {
                await statusCallback(status);
            } catch (e) {
                console.error("Status callback failed:", e);
            }
        };

        if (!archiveChannelId) {
            throw new Error("Submission does not have an archive channel set");
        }


        const archiveChannelRef = (await this.store.getChannelReferences()).find(c => c.id === archiveChannelId);
        if (!archiveChannelRef) {
            throw new Error("Archive channel reference not found");
        }

        await reportStatus('Collecting information...');

        const archiveChannelDiscord = await guildHolder.getGuild().channels.fetch(archiveChannelId).catch(() => null);
        if (!archiveChannelDiscord || archiveChannelDiscord.type !== ChannelType.GuildForum) {
            throw new Error('Archive channel not found or is not a forum channel');
        }

        const uploadChannel = await guildHolder.getGuild().channels.fetch(newEntryData.id).catch(() => null);
        if (!uploadChannel || !uploadChannel.isTextBased()) {
            throw new Error('Upload channel not found or is not text based');
        }

        const channelPath = safeJoinPath(this.folderPath, archiveChannelRef.path);
        const archiveChannel = await ArchiveChannel.requireFromFolder(channelPath);

        const existing = await this.store.findEntryBySubmissionId(newEntryData.id);
        const isSameChannel = existing && existing.channelRef.id === archiveChannelId;

        const entryRef: ArchiveEntryReference = {
            id: newEntryData.id,
            code: newEntryData.code,
            path: `${newEntryData.code}_${escapeString(newEntryData.name).replace(/\.+$/, '')}`,
        }

        if (existing) {
            const prior = existing.entry.getData();
            newEntryData.archivedAt = entryTimes(prior).archivedAt ?? newEntryData.archivedAt;
        }

        await managedDirectory(channelPath, false);
        const entryFolderPath = safeJoinPath(channelPath, fileLeaf(entryRef.path));

        if (!newEntryData.post) {
            newEntryData.post = {
                threadId: '',
                forumId: archiveChannelId,
                continuingMessageIds: [],
                threadURL: '',
                uploadMessageId: ''
            }
        }

        const existingData = existing?.entry.getData();
        const previousPost = existingData?.post;
        let wasArchived = false;
        if (previousPost && isSameChannel && !forceNew) {
            newEntryData.post = deepClone(previousPost);
        } else if (previousPost) {
            // The replacement must be working and committed before we retire the old post.
            newEntryData.post = { forumId: archiveChannelId, threadId: "", threadURL: "", continuingMessageIds: [], uploadMessageId: "" };
            const old = await guildHolder.getGuild().channels.fetch(previousPost.threadId).catch(() => null);
            wasArchived = !!old?.isThread() && !!old.archived;
        }

        // Verify known Discord destinations before moving or replacing any archive files.
        const post = newEntryData.post;
        let thread = post.threadId ? await existingDiscordItem(
            archiveChannelDiscord.threads.fetch(post.threadId, { force: true }), RESTJSONErrorCodes.UnknownChannel) : null;
        const canReuse = !forceAttachmentUpload && existingData && sameUploads(existingData, newEntryData);
        let uploadMessage = canReuse && previousPost?.uploadMessageId ? await existingDiscordItem(
            uploadChannel.messages.fetch(previousPost.uploadMessageId), RESTJSONErrorCodes.UnknownMessage) : null;

        if (existing) {
            const existingFolder = safeJoinPath(existing.channel.getFolderPath(), fileLeaf(existing.entryRef.path));
            await managedDirectory(existingFolder, false);
            if (existingFolder !== entryFolderPath) {
                // If the folder is different, we need to rename the old folder
                await git.mv(existingFolder, entryFolderPath);
            }

            if (!isSameChannel) {
                // If the channel is different, we need to remove the old entry from the old channel
                existing.channel.getData().entries.splice(existing.entryIndex, 1);
                await existing.channel.savePrivate();
                await git.add(existing.channel.getDataPath());

            }
        }

        await managedDirectory(entryFolderPath);

        const entry = new ArchiveEntry(newEntryData, entryFolderPath);

        const imageFolder = safeJoinPath(entryFolderPath, 'images');
        const attachmentFolder = safeJoinPath(entryFolderPath, 'attachments');

        await moveAttachments(newEntryData, imageFolder, attachmentFolder);

        if (reanalyzeAttachments) {
            await reportStatus('Reanalyzing attachments');
            const previousNames = newEntryData.attachments.map(file => file.name);
            await analyzeAttachments(newEntryData.attachments, entryFolderPath);
            if (newEntryData.attachments.some((file, i) => file.name !== previousNames[i])) uploadMessage = null;
        }

        if (existing && isSameChannel) {
            archiveChannel.getData().entries[existing.entryIndex] = entryRef;
        } else {
            // New entry
            archiveChannel.getData().entries.push(entryRef);
        }

        const entryPathPart = `${archiveChannelRef.path}/${entryRef.path}`;
        const attachmentUpload = await PostEmbed.createAttachmentUpload(entryFolderPath, newEntryData);
        if (!attachmentUpload.files.length) uploadMessage = null;
        else if (!uploadMessage) {
            await reportStatus('Uploading attachments...');
            const send = () => Notifier.send('publish', uploadChannel, attachmentUpload);
            uploadMessage = uploadChannel.isThread() ? await withOpenThread(uploadChannel, send) : await send();
        }
        post.uploadMessageId = uploadMessage?.id ?? "";

        // get comments
        const commentsFile = getCommentsFilePath(entryFolderPath);
        let comments: ArchiveComment[] = [];
        try {
            comments = (await readCommentsFile(commentsFile)) ?? [];
        }
        catch (e) {
            console.error("Error reading comments file:", e);
            throw e;
        }

        newEntryData.num_comments = comments.length;
        if (options.preparedFigures !== undefined) {
            const previous = existing?.entry.getData();
            if (isFeatureOn(this.guildHolder, "archiveHealth")) {
                await saveFigures(newEntryData, entryFolderPath, previous?.figures, options.preparedFigures, comments);
            } else if (previous) {
                // Switching a feature off must preserve the archive's confirmed links and local files.
                if (previous.relations) newEntryData.relations = previous.relations;
                if (previous.figures) newEntryData.figures = previous.figures;
                if (previous.versionRange && JSON.stringify(previous.records) === JSON.stringify(newEntryData.records)) {
                    newEntryData.versionRange = previous.versionRange;
                }
            }
        }

        const branchName = this.repo.getBranchName();

        // Next, create the post
        const messageChunks = await buildPostChunks(this.guildHolder, newEntryData, entryPathPart, branchName, uploadMessage);

        const postName = truncateStringWithEllipsis((newEntryData.code + " " + newEntryData.name).trim(),MAX_THREAD_NAME);
        const appliedTags = [...new Set(newEntryData.tags.map(tag=>tag.id).filter(id=>
            archiveChannelDiscord.availableTags.some(tag=>tag.id===id)))].slice(0,MAX_APPLIED_TAGS);
        let wasThreadCreated = false;
        if (!thread) {
            await reportStatus('Creating thread...');
            newEntryData.post.threadId = '';
            newEntryData.post.threadURL = '';
            newEntryData.post.continuingMessageIds = [];
            thread = await Notifier.forumPost('publish', archiveChannelDiscord, {
                message: {
                    content: `Pending...`,
                    flags: [MessageFlags.SuppressEmbeds, MessageFlags.SuppressNotifications]
                },
                name: postName,
                appliedTags,
            })
            wasThreadCreated = true;
        } else if (thread.archived) {
            await thread.setArchived(false);
            wasArchived = true;
        }

        try {
            if (!wasThreadCreated) await thread.setAppliedTags(appliedTags);
            const imagesChanged = wasThreadCreated || reprocessImages || (existingData && (
                existingData.images.length !== newEntryData.images.length ||
                existingData.images.some((image, index) => {
                    const next = newEntryData.images[index];
                    return getFileKey(image) !== getFileKey(next) || image.hash !== next.hash ||
                        (image.alt ?? image.description) !== (next.alt ?? next.description);
                })
            ));

            if (imagesChanged) {
                await reportStatus('Setting thread images...');
                await setThreadImages(this.guildHolder, this.folderPath, thread, newEntryData, entryPathPart, messageChunks[0], archiveChannelDiscord.defaultForumLayout === ForumLayoutType.GalleryView);
            }

            newEntryData.post.threadId = thread.id;
            newEntryData.post.threadURL = thread.url;

            const previous = entryHistory(existingData), current = entryHistory(newEntryData);
            newEntryData.pastPostThreadIds = mergeTwoArraysUnique(previous.threads, current.threads);
            newEntryData.reservedCodes = mergeTwoArraysUnique(previous.codes, current.codes);

            if (postName !== thread.name) await thread.edit({name:postName});

            newEntryData.post.continuingMessageIds = await writeThreadMessages(guildHolder, thread, messageChunks, newEntryData.post.continuingMessageIds || [], reportStatus);

            if (wasThreadCreated) { // check if there are comments to post
                await postCommentsToThread(this.guildHolder, thread, comments, entryFolderPath, reportStatus, async () => {
                    await writeFileAtomic(commentsFile, JSON.stringify(comments, null, 2));
                    await git.add(commentsFile);
                });
            }
        } finally {
            if (wasArchived) await thread.setArchived(true, 'Thread was previously archived');
        }

        await reportStatus('Saving data in repository...');
        await entry.savePrivate();
        await archiveChannel.savePrivate();
        await git.add(archiveChannel.getDataPath());

        await git.add(await this.store.updateEntryReadme(entry));

        await git.add(entryFolderPath);
        await git.add(channelPath); // to update currentCodeId and entries

        await this.indexManager.setSubmissionIDForPostID(thread.id, newEntryData.id);
        this.ignored.remove(newEntryData.id);


        if (existing) {
            const oldPath = existing.channelRef.path + '/' + existing.entryRef.path;
            const newPath = archiveChannelRef.path + '/' + entryRef.path;
            const oldEntryData = existing.entry.getData();

            const needsRefreshReferences = oldEntryData.post?.threadURL !== newEntryData.post?.threadURL || oldPath !== newPath;
            if (needsRefreshReferences) {
                await reportStatus('Updating cross-references in archive...');
                await this.updateCrossReferences(newEntryData.id, newEntryData.post?.threadURL || '', newPath);
            }

            await reportStatus('Running post-update tasks...');

            this.guildHolder.onPostUpdate(oldEntryData, entry.getData()).catch(e => {
                console.error("Error handling post update:", e);
            });
        } else {
            await reportStatus('Running post-add tasks...');
            this.guildHolder.onPostAdd(entry.getData()).catch(e => {
                console.error("Error handling post add:", e);
            });
        }

        const result = { oldEntryData: existingData, newEntryData: entry.getData() };
        // A submission publish retires the previous upload after its own commit. Maintenance
        // callers stage many entries in one transaction and can now use the saved replacement.
        if (!options.deferUploadRetirement) await retirePreviousUpload(guildHolder, uploadChannel, result);
        return result;
    }

    /**
     * Points every reference to the entry `entryId` (in other entries, which are republished, and in dictionary
     * definitions) at its new thread URL and path. Requires the repository lock.
     */
    private async updateCrossReferences(entryId: Snowflake, newURL: string, newPath: string): Promise<void> {
        this.dictionaryManager.invalidateArchiveIndex();

        // just swap urls, no need to reanalyze
        await this.store.iterateAllEntries(async (entry: ArchiveEntry) => {
            if (entry.getData().id === entryId) {
                return;
            }

            // check references
            const otherData = entry.getData();
            const references = otherData.references;
            const authorReferences = otherData.author_references;

            // check if any are post
            let updated = false;
            for (const reference of references) {
                if (reference.type === ReferenceType.ARCHIVED_POST && reference.id === entryId) {
                    reference.url = newURL;
                    reference.path = newPath;
                    updated = true;
                }
            }

            for (const authorReference of authorReferences) {
                if (authorReference.type === ReferenceType.ARCHIVED_POST && authorReference.id === entryId) {
                    authorReference.url = newURL;
                    authorReference.path = newPath;
                    updated = true;
                }
            }

            if (updated && otherData.post) {
                await this.addOrUpdateEntryFromData(otherData, otherData.post.forumId, {}, async () => {
                    // do nothing
                }).catch(e => {
                    console.error("Error updating entry for URL update:", e);
                });
            }
        }).catch(e => {
            console.error("Error iterating all entries:", e);
        });

        // update definitions
        await this.dictionaryManager.iterateEntries(async (definition) => {
            let updated = false;
            for (const reference of definition.references) {
                if (reference.type === ReferenceType.ARCHIVED_POST && reference.id === entryId) {
                    reference.url = newURL;
                    reference.path = newPath;
                    updated = true;
                }
            }
            if (updated) {
                await this.dictionaryManager.saveEntry(definition);
                await this.dictionaryManager.updateStatusMessage(definition).catch(e => {
                    console.error("Error updating definition status message:", e);
                });
            }
        });
    }
}
