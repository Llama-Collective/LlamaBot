import fs from "fs/promises";
import { ForumChannel, Snowflake } from "discord.js";
import type { GuildHolder } from "../GuildHolder.js";
import { ConfigManager } from "../config/ConfigManager.js";
import { ArchiveChannelReference } from "./RepositoryConfigs.js";
import { ArchiveChannel, ArchiveEntryReference } from "./ArchiveChannel.js";
import { ArchiveEntry, ArchiveEntryData } from "./ArchiveEntry.js";
import { ArchiveRepository } from "./ArchiveRepository.js";
import { ArchiveSearchIndex } from "./ArchiveSearchIndex.js";
import { ArchiveStore } from "./ArchiveStore.js";
import { AddOrUpdateEntryOptions, EntryPublisher, updateSubmissionFromEntryData } from "./EntryPublisher.js";
import { DictionaryManager } from "./DictionaryManager.js";
import { generateDocumentEmbeddings } from "../llm/EmbeddingUtils.js";
import { SubmissionConfigs } from "../submissions/SubmissionConfigs.js";
import { deepClone, escapeString, getCodeAndDescriptionFromTopic, mergeTwoArraysUnique } from "../utils/Util.js";
import { fileLeaf, managedDirectory, managedFile, mediaPath, safeJoinPath } from "../utils/SafePath.js";
import { writeFileAtomic } from "../utils/AtomicFile.js";

/**
 * Brings the repository's channels in line with the archive forums: removes channels that are gone, adds new ones,
 * renames and recodes changed ones (moving their entries and republishing them), then rebuilds the indexes.
 */
export class ArchiveChannelSetup {
    constructor(
        private readonly guildHolder: GuildHolder,
        private readonly folderPath: string,
        private readonly repo: ArchiveRepository,
        private readonly store: ArchiveStore,
        private readonly searchIndex: ArchiveSearchIndex,
        private readonly publisher: EntryPublisher,
        private readonly dictionaryManager: DictionaryManager,
        private readonly configManager: ConfigManager,
        private readonly configFilePath: string,
    ) { }

    async setupArchives(channels: ForumChannel[]): Promise<void> {
        const git = this.repo.requireGit();
        await this.repo.withRepoLock(async () => {

            this.dictionaryManager.invalidateArchiveIndex();

            const reMapped: ArchiveChannelReference[] = [];
            const channelsArray = Array.from(channels.values());

            const embeddingsTextToGenerate: string[] = [];
            const codeAndDescriptions: string[][] = [];
            const posititons: number[] = [];
            for (const channel of channelsArray) {
                await channel.fetch();
                const { code, description } = getCodeAndDescriptionFromTopic(channel.topic || '');
                if (!code) {
                    throw new Error(`Channel ${channel.name} (${channel.id}) does not have a valid code in the topic.`);
                }

                codeAndDescriptions.push([code, description || 'No description', channel.name, channel.parent?.name || '']);
                posititons.push(channel.rawPosition);
                embeddingsTextToGenerate.push(`Channel: ${channel.name}\nDesigns archived in this channel: ${description || 'No description'}`);
            }

            const allEmbeddings = await generateDocumentEmbeddings(embeddingsTextToGenerate).catch(() => null);


            for (let i = 0; i < channelsArray.length; i++) {
                const channel = channelsArray[i];
                const [code, description, name, category] = codeAndDescriptions[i];
                const embeddings = allEmbeddings ? allEmbeddings.embeddings[i] : undefined;
                reMapped.push({
                    id: channel.id,
                    name,
                    code,
                    embedding: embeddings,
                    category,
                    path: `Archive/${fileLeaf(`${code}_${escapeString(name).replace(/\.+$/, '')}`)}`,
                    description: description || 'No description',
                    position: posititons[i]
                });
            }

            // sort by position
            reMapped.sort((a, b) => a.position - b.position);


            const existingChannels = await this.store.getChannelReferences();
            const newChannels = reMapped.filter(c => !existingChannels.some(ec => ec.id === c.id));
            const removedChannels = existingChannels.filter(ec => !reMapped.some(c => c.id === ec.id));
            const modifiedChannels = reMapped.filter(c => {
                const existing = existingChannels.find(ec => ec.id === c.id);
                return existing && (existing.name !== c.name || existing.description !== c.description || existing.code !== c.code || existing.category !== c.category);
            });

            // First, remove any channels that no longer exist
            for (const channel of removedChannels) {
                const channelPath = safeJoinPath(this.folderPath, channel.path);
                await managedDirectory(channelPath, false);
                // Commit the removal
                for (const file of await fs.readdir(channelPath)) {
                    const filePath = safeJoinPath(channelPath, file);
                    // recursive
                    await fs.rm(filePath, { recursive: true, force: true });
                }
                await git.rm(['-r', channelPath]);
                await this.repo.commit(`Removed channel ${channel.name} (${channel.code})`);
            }

            // Then, add new channels
            for (const channel of newChannels) {
                const channelPath = safeJoinPath(this.folderPath, channel.path);

                await managedDirectory(channelPath);

                // make new channel
                const newChannel = ArchiveChannel.newFromReference(channel, channelPath);
                await newChannel.savePrivate();


                // Commit the new channel
                await git.add(channelPath);
                await this.repo.commit(`Added channel ${channel.name} (${channel.code})`);
            }

            const republishQueue: { entryData: ArchiveEntryData, archiveChannelId: Snowflake, options: AddOrUpdateEntryOptions }[] = [];

            // Finally, update modified channels
            for (const channel of modifiedChannels) {
                const oldChannel = existingChannels.find(ec => ec.id === channel.id);
                if (!oldChannel) continue;
                const oldPath = safeJoinPath(this.folderPath, oldChannel.path);
                const newPath = safeJoinPath(this.folderPath, channel.path);
                await managedDirectory(oldPath, false);

                // Rename the folder if the path has changed
                if (oldPath !== newPath) {
                    const newPathExists = await fs.access(newPath).then(() => true).catch(() => false);
                    if (newPathExists) {
                        await managedDirectory(newPath, false);
                        const newPathEntries = await fs.readdir(newPath);
                        if (newPathEntries.length === 0) {
                            // Clean up stale empty folder so `git mv oldPath newPath` performs a rename.
                            await fs.rmdir(newPath);
                        } else {
                            throw new Error(`Cannot rename channel folder from ${oldChannel.path} to ${channel.path}: destination already exists`);
                        }
                    }
                    await git.mv(oldPath, newPath);
                }

                // check each post. Iterate through the files in the new path
                const channelInstance = await ArchiveChannel.fromFolder(newPath);
                if (!channelInstance) {
                    throw new Error(`Channel ${channel.name} (${channel.id}) not found in repository`);
                }

                const entries = channelInstance.getData().entries;
                const newEntries: ArchiveEntryReference[] = [];
                for (const oldEntryRef of entries) {
                    // Check if the file is a directory
                    const newEntryRef: ArchiveEntryReference = {
                        ...oldEntryRef
                    };

                    // get name and code
                    const oldEntry = await ArchiveEntry.fromFolder(safeJoinPath(newPath, oldEntryRef.path));
                    if (!oldEntry) {
                        throw new Error(`Old entry ${oldEntryRef.code} not found in repository`);
                    }

                    const oldEntryData = oldEntry.getData();
                    const oldEntryCode = oldEntryData.code || oldEntryRef.code;
                    let remappedCode = oldEntryCode;
                    if (oldChannel.code !== channel.code) {
                        if (oldEntryCode.startsWith(oldChannel.code)) {
                            remappedCode = channel.code + oldEntryCode.slice(oldChannel.code.length);
                        } else {
                            const numberSuffix = oldEntryCode.match(/\d+$/)?.[0];
                            remappedCode = numberSuffix ? (channel.code + numberSuffix) : (channel.code + oldEntryCode);
                        }
                    }

                    newEntryRef.code = remappedCode;
                    newEntryRef.path = `${newEntryRef.code}_${escapeString(oldEntryData.name || '').replace(/\.+$/, '')}`;

                    const oldFolderPath = safeJoinPath(newPath, fileLeaf(oldEntryRef.path));
                    await managedDirectory(oldFolderPath, false);
                    const newFolderPath = safeJoinPath(newPath, fileLeaf(newEntryRef.path));
                    // Rename
                    if (oldFolderPath !== newFolderPath) {
                        await git.mv(oldFolderPath, newFolderPath);
                    }

                    // Load entry
                    const entry = await ArchiveEntry.fromFolder(newFolderPath);
                    if (!entry) {
                        throw new Error(`Entry ${oldEntryRef.code} not found in repository`);
                    }
                    entry.getData().code = newEntryRef.code;
                    entry.getData().reservedCodes = mergeTwoArraysUnique(entry.getData().reservedCodes || [], [oldEntryCode, newEntryRef.code]);

                    // Rename attachment files
                    if (oldEntryCode !== newEntryRef.code) {
                        for (const attachment of entry.getData().attachments) {
                            if (attachment.name.startsWith(oldEntryCode)) {
                                attachment.name = newEntryRef.code + attachment.name.slice(oldEntryCode.length);
                            }

                            const oldAttachmentPath = attachment.path || '';
                            if (!oldAttachmentPath) {
                                continue;
                            }

                            // split the path to get the file name
                            const oldPathParts = oldAttachmentPath.split('/');
                            const oldFileName = oldPathParts.pop() || '';
                            const newFileName = oldFileName.startsWith(oldEntryCode)
                                ? newEntryRef.code + oldFileName.slice(oldEntryCode.length)
                                : oldFileName;

                            oldPathParts.push(newFileName);
                            const newAttachmentPath = oldPathParts.join('/');
                            if (oldAttachmentPath !== newAttachmentPath) {
                                const fullOldPath = mediaPath(newFolderPath, oldAttachmentPath, true);
                                const fullNewPath = mediaPath(newFolderPath, newAttachmentPath, true);
                                await managedFile(fullOldPath);
                                await managedFile(fullNewPath);
                                await git.mv(fullOldPath, fullNewPath);
                                attachment.path = newAttachmentPath;
                            }
                        }
                    }

                    // Save the entry
                    await git.add(entry.getDataPath());
                    await entry.savePrivate();
                    newEntries.push(newEntryRef);
                }

                channelInstance.getData().name = channel.name;
                channelInstance.getData().category = channel.category;
                channelInstance.getData().description = channel.description;
                channelInstance.getData().code = channel.code;
                channelInstance.getData().entries = newEntries;
                await channelInstance.savePrivate();

                if (oldPath !== newPath) {
                    // Queue entries to republish after channel references are updated.
                    for (const entryRef of newEntries) {
                        const entryPath = safeJoinPath(newPath, entryRef.path);
                        const entry = await ArchiveEntry.fromFolder(entryPath);
                        if (!entry) {
                            throw new Error(`Entry ${entryRef.code} not found in repository`);
                        }
                        republishQueue.push({
                            entryData: deepClone(entry.getData()),
                            archiveChannelId: channel.id,
                            options: {
                                forceAttachmentUpload: oldChannel.code !== channel.code
                            }
                        });
                    }
                }

                // Commit the changes
                let msg;
                if (oldChannel.code !== channel.code) {
                    msg = `Changed code for channel ${oldChannel.name} from ${oldChannel.code} to ${channel.code}`;
                } else if (oldChannel.name !== channel.name) {
                    msg = `Renamed channel ${oldChannel.name} to ${channel.name} (${channel.code})`;
                } else {
                    msg = `Updated channel ${oldChannel.name} (${channel.code})`;
                }
                await git.add(newPath);
                await this.repo.commit(msg);
            }

            // Finally, save the new config
            await this.store.setChannelReferences(reMapped);

            for (const { entryData, archiveChannelId, options } of republishQueue) {
                const result = await this.publisher.addOrUpdateEntryFromData(entryData, archiveChannelId, options, async () => { });
                const submission = await this.guildHolder.getSubmissionsManager().getSubmission(entryData.id);
                if (submission) {
                    submission.getConfigManager().setConfig(SubmissionConfigs.ARCHIVE_CHANNEL_ID, archiveChannelId);
                    updateSubmissionFromEntryData(submission, result.newEntryData);
                    await submission.save();
                    await submission.statusUpdated();
                }
            }

            // if config file path doesnt exist, create it
            if (!await fs.access(this.configFilePath).then(() => true).catch(() => false)) {
                await writeFileAtomic(this.configFilePath, JSON.stringify({}, null, 2));
            }
            await this.configManager.saveConfig();

            // Rebuild index
            await this.searchIndex.build();
            await this.dictionaryManager.rebuildIndexAndEmbeddings();

            // Add config if it doesn't exist
            await git.add(this.configFilePath);
            await this.repo.commitAndPush('Updated repository configuration');
        });
    }
}
