import { checkedForumTags } from "../guild/ForumTags.js";
import { MAX_APPLIED_TAGS } from "../ui/DiscordLimits.js";
import { AnyThreadChannel, ChannelType, ForumChannel, GuildForumTag } from "discord.js";
import type { GuildHolder } from "../GuildHolder.js";
import { ConfigManager } from "../config/ConfigManager.js";
import { GuildConfigs } from "../config/GuildConfigs.js";
import { GlobalTag, RepositoryConfigs } from "./RepositoryConfigs.js";
import { ArchiveChannel } from "./ArchiveChannel.js";
import { ArchiveEntry } from "./ArchiveEntry.js";
import { ArchiveRepository } from "./ArchiveRepository.js";
import { ArchiveSearchIndex } from "./ArchiveSearchIndex.js";
import { ArchiveStore } from "./ArchiveStore.js";
import { DictionaryManager } from "./DictionaryManager.js";
import { IgnoredUpdates } from "./IgnoredUpdates.js";
import { IndexManager } from "./IndexManager.js";
import { errorMessage } from "./GitUtils.js";
import { Notifier } from "../notify/Notifier.js";
import { routeNotice } from "../notify/NoticePolicy.js";
import { SubmissionConfigs } from "../submissions/SubmissionConfigs.js";
import { Tag } from "../submissions/Tag.js";
import { deepClone } from "../utils/Util.js";
import { safeJoinPath } from "../utils/SafePath.js";

/**
 * Keeps forum tags, archived entries' tags and submissions' tags in step: global tag changes, restoring tags, tag
 * deletion, and tags changed by hand on a post thread.
 */
export class ArchiveTagSync {
    constructor(
        private readonly guildHolder: GuildHolder,
        private readonly folderPath: string,
        private readonly repo: ArchiveRepository,
        private readonly store: ArchiveStore,
        private readonly searchIndex: ArchiveSearchIndex,
        private readonly dictionaryManager: DictionaryManager,
        private readonly indexManager: IndexManager,
        private readonly configManager: ConfigManager,
        private readonly configFilePath: string,
        private readonly ignored: IgnoredUpdates,
    ) { }

    /** The forum channels in the guild's archive categories. */
    private async fetchArchiveForums(): Promise<ForumChannel[]> {
        const archiveChannels = await this.guildHolder.getGuild().channels.fetch();
        const archiveCategories = this.guildHolder.getConfigManager().getConfig(GuildConfigs.ARCHIVE_CATEGORY_IDS);
        return Array.from(
            archiveChannels
                .filter(c => c?.type === ChannelType.GuildForum && c.parentId && archiveCategories.includes(c.parentId))
                .values()
        ) as ForumChannel[];
    }

    async restoreTags(): Promise<void> {

        await this.repo.withRepoLock(async () => {
            const globalTags = this.configManager.getConfig(RepositoryConfigs.GLOBAL_TAGS);
            const forumChannels = await this.fetchArchiveForums();

            const channelRefs = await this.store.getChannelReferences();
            const changedEntryPaths: string[] = [];

            for (const forum of forumChannels) {
                const channelRef = channelRefs.find(r => r.id === forum.id);
                if (!channelRef) continue;

                const channelPath = safeJoinPath(this.folderPath, channelRef.path);
                const archiveChannel = await ArchiveChannel.fromFolder(channelPath);
                if (!archiveChannel) continue;

                const tagsInEntries = new Map<string, Tag>();


                const entries = archiveChannel.getData().entries;

                for (const entryRef of entries) {
                    const entryPath = safeJoinPath(channelPath, entryRef.path);
                    const entry = await ArchiveEntry.fromFolder(entryPath);
                    if (!entry) continue;

                    const entryData = entry.getData();
                    for (const tag of entryData.tags) {
                        const tagExisting = tagsInEntries.get(tag.id);
                        if (!tagExisting) {
                            tagsInEntries.set(tag.id, tag);
                        } else {
                            // check if id is same
                            if (tagExisting.name !== tag.name) {
                                throw new Error(`Conflicting tag names for ID ${tag.id}: ${tagExisting.name} and ${tag.name}`);
                            }
                        }
                    }
                }


                const available = forum.availableTags;


                const globalTagData = globalTags.map(gt => {
                    const matchByNameAvailable = available.find(t => t.name === gt.name);
                    const matchByNameEntries = Array.from(tagsInEntries.values()).find(t => t.name === gt.name);
                    return {
                        id: matchByNameAvailable ? matchByNameAvailable.id : matchByNameEntries?.id,
                        name: gt.name,
                        moderated: !!gt.moderated,
                        emoji: gt.emoji ? { id: null, name: gt.emoji } : null,
                    };
                });

                const otherTags = Array.from(tagsInEntries.values()).filter((tag) => {
                    if (globalTagData.some(gt => gt.name === tag.name)) {
                        return false;
                    }
                    return true;
                }).map((tag) => {
                    const matchByIDAvailable = available.find(t => t.id === tag.id);
                    const matchByNameAvailable = available.find(t => t.name === tag.name);

                    if (matchByIDAvailable && matchByNameAvailable?.name === tag.name) {
                        return matchByIDAvailable;
                    }

                    if (matchByNameAvailable) {
                        return matchByNameAvailable;
                    }

                    return {
                        id: tag.id,
                        name: tag.name,
                        moderated: false,
                        emoji: null,
                    };
                });

                const newTags = [...globalTagData, ...otherTags];

                // Only update if changed
                const changed = newTags.length !== available.length || newTags.some((t, i) => {
                    const cur = available[i];
                    return !cur || cur.id !== t.id || cur.name !== t.name || cur.moderated !== t.moderated || (cur.emoji?.name || null) !== (t.emoji?.name || null);
                });

                if (changed) {
                    await forum.setAvailableTags(checkedForumTags(newTags));
                }

                // get new available tags
                await forum.fetch();

                const newAvailable = forum.availableTags;

                const byIdMap = new Map<string, string>();
                const byNameMap = new Map<string, string>();
                for (const tag of newAvailable) {
                    byIdMap.set(tag.id, tag.name);
                    byNameMap.set(tag.name, tag.id);
                }

                // Update stored entries for this channel based on tag IDs

                let channelChanged = false;

                for (const entryRef of entries) {
                    const entryPath = safeJoinPath(channelPath, entryRef.path);
                    const entry = await ArchiveEntry.fromFolder(entryPath);
                    if (!entry) continue;
                    const entryData = entry.getData();
                    if (!entryData.post) continue;

                    // update tags
                    const updatedTags = entryData.tags
                        .map(tag => {
                            if (byNameMap.has(tag.name)) {
                                return { id: byNameMap.get(tag.name)!, name: tag.name };
                            }

                            const byIdName = byIdMap.get(tag.id);
                            if (byIdName) {
                                return { id: tag.id, name: byIdName };
                            }
                            return tag;
                        });

                    entryData.tags = updatedTags;
                    await entry.savePrivate();
                    await this.repo.getGit()?.add(entry.getDataPath()).catch(() => { });
                    await this.repo.getGit()?.add(await this.store.updateEntryReadme(entry)).catch(() => { });
                    channelChanged = true;
                    changedEntryPaths.push(entry.getDataPath());

                    // update discord thread
                    const thread = await forum.threads.fetch(entryData.post.threadId)

                    if (thread) {

                        const newIds = [...new Set(updatedTags.map(t => t.id).filter(id => byIdMap.has(id)))];
                        const currentTags = thread.appliedTags;
                        const idsAreSame = newIds.length === currentTags.length && newIds.every(id => currentTags.includes(id));
                        if (!idsAreSame && newIds.length <= MAX_APPLIED_TAGS) {


                            const wasArchived = thread.archived;

                            this.ignored.add(entryData.id);
                            try {
                                if (wasArchived) {
                                    await thread.setArchived(false);
                                }
                                await thread.setAppliedTags(newIds);
                                if (wasArchived) {
                                    await thread.setArchived(true);
                                }
                            } finally {
                                this.ignored.remove(entryData.id);
                            }
                        }
                    }

                    // update submission
                    const submission = await this.guildHolder.getSubmissionsManager().getSubmission(entryData.id);
                    if (submission) {
                        const pastSubmissionTags = submission.getConfigManager().getConfig(SubmissionConfigs.TAGS) || [];
                        const submissionTagsAreSame = pastSubmissionTags.length === updatedTags.length &&
                            pastSubmissionTags.every(t => updatedTags.some(ut => ut.id === t.id && ut.name === t.name));
                        if (!submissionTagsAreSame) {
                            // set tags
                            submission.getConfigManager().setConfig(SubmissionConfigs.TAGS, entryData.tags);
                            await submission.save();
                            await submission.statusUpdated();
                        }
                    }
                }

                if (channelChanged) {
                    await archiveChannel.savePrivate();
                    await this.repo.getGit()?.add(archiveChannel.getDataPath()).catch(() => { });
                }
            }

            if (changedEntryPaths.length > 0) {
                await this.searchIndex.build().catch(() => { });
                await this.dictionaryManager.rebuildIndexAndEmbeddings().catch(() => { });
                await this.repo.commitAndPush('Synced archive tags after global tag restore').catch((e) => {
                    console.error("Error committing restored tags:", errorMessage(e));
                });
            }
        });
    }

    async deleteTag(name: string): Promise<void> {
        await this.repo.withRepoLock(async () => {
            const forumChannels = await this.fetchArchiveForums();
            const channelRefs = await this.store.getChannelReferences();
            for (const forum of forumChannels) {
                const channelRef = channelRefs.find(r => r.id === forum.id);
                if (!channelRef) continue;

                const newAvailableTags = forum.availableTags.filter(t => t.name !== name);
                if (newAvailableTags.length === forum.availableTags.length) {
                    continue;
                }

                await forum.setAvailableTags(checkedForumTags(newAvailableTags));
            }

        });

    }

    /**
     * Synchronize global tags to all archive forum channels in Discord, ensuring
     * global tags appear first (preserving the order in config), then any
     * channel-specific tags. Options allow preserving tag IDs on rename and
     * choosing which removed globals should also be deleted from forums.
     */
    async applyGlobalTagChanges(
        newGlobalTags: GlobalTag[],
        options?: { renamedFromMap?: Map<string, string>, deleteRemovedTagNames?: Iterable<string> }
    ): Promise<void> {
        await this.repo.withRepoLock(async () => {

            const oldGlobalTags = this.configManager.getConfig(RepositoryConfigs.GLOBAL_TAGS);

            const renamedFromMap = options?.renamedFromMap;
            const deleteRemovedTagNames = new Set(options?.deleteRemovedTagNames ?? []);
            const newGlobalTagNames = new Set(newGlobalTags.map(t => t.name));
            const renameSources = new Set<string>(renamedFromMap ? Array.from(renamedFromMap.values()) : []);

            const forumChannels = await this.fetchArchiveForums();

            const channelRefs = await this.store.getChannelReferences();
            const changedEntryPaths: string[] = [];

            for (const forum of forumChannels) {
                const channelRef = channelRefs.find(r => r.id === forum.id);
                if (!channelRef) continue;

                const availableForReuse = deepClone(forum.availableTags);
                const oldGlobalTagsAvailable = oldGlobalTags.map(gt => {
                    const foundIndex = availableForReuse.findIndex(t => t.name === gt.name);
                    if (foundIndex === -1) {
                        return null;
                    }

                    // Remove from the pool if it stays global, is being renamed, or we intend to delete this removed global.
                    const shouldConsume = newGlobalTagNames.has(gt.name) || renameSources.has(gt.name) || deleteRemovedTagNames.has(gt.name);
                    if (shouldConsume) {
                        const tag = availableForReuse[foundIndex];
                        availableForReuse.splice(foundIndex, 1);
                        return tag;
                    }
                    return null;
                }).filter(Boolean) as GuildForumTag[];

                const globalTagData = newGlobalTags.map(gt => {
                    // check if renamed
                    const renamedFrom = renamedFromMap?.get(gt.name);
                    if (renamedFrom) {
                        const oldTagIndex = oldGlobalTagsAvailable.findIndex(ogt => ogt.name === renamedFrom);
                        if (oldTagIndex !== -1) {
                            const oldTag = oldGlobalTagsAvailable[oldTagIndex];
                            oldGlobalTagsAvailable.splice(oldTagIndex, 1);
                            oldTag.name = gt.name;
                            oldTag.moderated = !!gt.moderated;
                            oldTag.emoji = gt.emoji ? { id: null, name: gt.emoji } : null;
                            return oldTag;
                        }
                    }

                    // unchanged global tag: reuse the existing tag object so the ID is preserved
                    const existingIdx = oldGlobalTagsAvailable.findIndex(ogt => ogt.name === gt.name);
                    if (existingIdx !== -1) {
                        const tag = oldGlobalTagsAvailable[existingIdx];
                        oldGlobalTagsAvailable.splice(existingIdx, 1);
                        tag.moderated = !!gt.moderated;
                        tag.emoji = gt.emoji ? { id: null, name: gt.emoji } : null;
                        return tag;
                    }

                    // brand new global tag: try to reuse any remaining tag object (unlikely) else create fresh
                    const matchByNameAvailableIndex = availableForReuse.findIndex(t => t.name === gt.name);
                    if (matchByNameAvailableIndex !== -1) {
                        const tag = availableForReuse[matchByNameAvailableIndex];
                        availableForReuse.splice(matchByNameAvailableIndex, 1);
                        tag.moderated = !!gt.moderated;
                        tag.emoji = gt.emoji ? { id: null, name: gt.emoji } : null;
                        return tag;
                    }

                    return {
                        id: null,
                        name: gt.name,
                        moderated: !!gt.moderated,
                        emoji: gt.emoji ? { id: null, name: gt.emoji } : null,
                    }
                }) as GuildForumTag[];

                let newTags = [...globalTagData, ...availableForReuse];

                // Only update if changed
                const changed = newTags.length !== forum.availableTags.length || newTags.some((t, i) => {
                    const cur = forum.availableTags[i];
                    return !cur || cur.id !== t.id || cur.name !== t.name || cur.moderated !== t.moderated || (cur.emoji?.name || null) !== (t.emoji?.name || null);
                });

                if (!changed) {
                    continue;
                }

                await forum.setAvailableTags(checkedForumTags(newTags));
                // get new available tags
                await forum.fetch();
                newTags = forum.availableTags;

                // Update stored entries for this channel based on tag IDs
                const channelPath = safeJoinPath(this.folderPath, channelRef.path);
                const archiveChannel = await ArchiveChannel.fromFolder(channelPath);
                if (!archiveChannel) continue;
                const entries = archiveChannel.getData().entries;
                let channelChanged = false;

                for (const entryRef of entries) {
                    const entryPath = safeJoinPath(channelPath, entryRef.path);
                    const entry = await ArchiveEntry.fromFolder(entryPath);
                    if (!entry) continue;
                    const entryData = entry.getData();
                    const updatedTags = entryData.tags
                        .map(tag => {
                            const match = newTags.find(t => t.id === tag.id);
                            if (!match) return null;
                            return { id: match.id!, name: match.name };
                        })
                        .filter(Boolean) as { id: string, name: string }[];

                    const needsUpdate = updatedTags.length !== entryData.tags.length ||
                        updatedTags.some((t, idx) => t.name !== entryData.tags[idx]?.name);

                    if (needsUpdate) {
                        entryData.tags = updatedTags;
                        await entry.savePrivate();
                        await this.repo.getGit()?.add(entry.getDataPath()).catch(() => { });
                        await this.repo.getGit()?.add(await this.store.updateEntryReadme(entry)).catch(() => { });
                        channelChanged = true;
                        changedEntryPaths.push(entry.getDataPath());

                        // update submission
                        const submission = await this.guildHolder.getSubmissionsManager().getSubmission(entryData.id);
                        if (submission) {
                            // set tags
                            submission.getConfigManager().setConfig(SubmissionConfigs.TAGS, entryData.tags);
                            await submission.save();
                            await submission.statusUpdated();
                        }
                    }
                }

                if (channelChanged) {
                    await archiveChannel.savePrivate();
                    await this.repo.getGit()?.add(archiveChannel.getDataPath()).catch(() => { });
                }
            }

            this.configManager.setConfig(RepositoryConfigs.GLOBAL_TAGS, deepClone(newGlobalTags));
            await this.configManager.saveConfig();
            await this.repo.add(this.configFilePath);
            await this.searchIndex.build().catch(() => { });
            await this.repo.commitAndPush('Adjusted global tags').catch((e) => {
                console.error("Error committing global tag changes:", errorMessage(e));
            });
        });
    }

    /** Takes tags changed by hand on an archive post thread into the entry and its submission. */
    async handlePostThreadUpdate(thread: AnyThreadChannel): Promise<void> {
        const parent = thread.parent;
        if (!parent || parent.type !== ChannelType.GuildForum) {
            return; // No parent, nothing to do
        }
        const git = this.repo.requireGit();

        const postId = thread.id;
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

                // get tags from the thread
                const availableTags = parent.availableTags;
                const newTags = []
                for (const tag of thread.appliedTags) {
                    const availableTag = availableTags.find(t => t.id === tag);
                    if (availableTag) {
                        newTags.push(availableTag);
                    }
                }

                const entryData = found.entry.getData();
                const oldData = deepClone(entryData);

                const addedTags = [];
                const removedTags = []
                const modifiedTags = [];

                for (const tag of newTags) {
                    const existingTag = entryData.tags.find(t => t.id === tag.id);
                    if (existingTag) {
                        if (existingTag.name !== tag.name) {
                            modifiedTags.push(tag);
                        }
                    } else {
                        addedTags.push(tag);
                    }
                }

                for (const tag of entryData.tags) {
                    const existingTag = newTags.find(t => t.id === tag.id);
                    if (!existingTag) {
                        removedTags.push(tag);
                    }
                }

                if (addedTags.length === 0 && removedTags.length === 0 && modifiedTags.length === 0) {
                    // No tags changed, nothing to do
                    return;
                }

                entryData.tags = newTags.map(tag => ({
                    id: tag.id,
                    name: tag.name
                }));

                await found.channel.savePrivate();
                await git.add(found.channel.getDataPath());
                await found.entry.savePrivate();
                await git.add(found.entry.getDataPath());
                await git.add(await this.store.updateEntryReadme(found.entry));
                // check submission
                try {
                    const submission = await this.guildHolder.getSubmissionsManager().getSubmission(submissionId);
                    if (submission) {
                        submission.getConfigManager().setConfig(SubmissionConfigs.TAGS, entryData.tags);

                        // send message to the user
                        const channel = await submission.getSubmissionChannel();
                        if (channel) {

                            let message = ``;
                            if (addedTags.length > 0) {
                                if (addedTags.length === 1) {
                                    message += `Added tag **${addedTags[0].name}**`;
                                } else {
                                    message += `Added tags **${addedTags.map(t => t.name).join(', ')}**`;
                                }
                            }

                            if (removedTags.length > 0) {
                                if (message.length > 0) {
                                    message += `, `;
                                }
                                if (removedTags.length === 1) {
                                    message += `Removed tag **${removedTags[0].name}**`;
                                } else {
                                    message += `Removed tags **${removedTags.map(t => t.name).join(', ')}**`;
                                }
                            }

                            if (addedTags.length > 0 || removedTags.length > 0) {
                                // quietBot: the panel shows the tags; nothing is posted.
                                if (routeNotice(this.guildHolder, 'status', channel.id) === 'post') {
                                    await Notifier.send('status', channel, {
                                        content: message + (removedTags.length > 0 ? ' from the post.' : ' to the post.'),
                                    });
                                }
                                await submission.save();
                                await submission.statusUpdated();

                                await this.searchIndex.build();
                            }
                        }
                    }
                } catch (e: any) {
                    console.error("Error updating submission config:", e.message);
                }

                await this.repo.commitAndPush(`Updated tags for ${entryData.code} because thread was updated`);

                this.guildHolder.onPostUpdate(oldData, entryData).catch(e => {
                    console.error("Error handling post update:", e);
                });
            } catch (e) {
                console.error("Error handling post thread update:", e);
            }
        });
    }
}
