import fs from "fs/promises";
import { AnyThreadChannel, ChannelType } from "discord.js";
import type { GuildHolder } from "../GuildHolder.js";
import { ArchiveEntryData } from "./ArchiveEntry.js";
import { ArchiveRepository } from "./ArchiveRepository.js";
import { ArchiveSearchIndex } from "./ArchiveSearchIndex.js";
import { ArchiveStore } from "./ArchiveStore.js";
import { updateSubmissionFromEntryData } from "./EntryPublisher.js";
import { IgnoredUpdates } from "./IgnoredUpdates.js";
import { IndexManager } from "./IndexManager.js";
import { errorMessage } from "./GitUtils.js";
import { Notifier } from "../notify/Notifier.js";
import { routeNotice } from "../notify/NoticePolicy.js";
import { tellOwnerOfStatus } from "../notify/DirectNotice.js";
import type { Submission } from "../submissions/Submission.js";
import { SubmissionConfigs } from "../submissions/SubmissionConfigs.js";
import { SubmissionStatus } from "../submissions/SubmissionStatus.js";
import { safeJoinPath } from "../utils/SafePath.js";

/** Takes entries out of the archive: retraction by staff, and a post thread deleted in Discord. */
export class EntryRemoval {
    constructor(
        private readonly guildHolder: GuildHolder,
        private readonly repo: ArchiveRepository,
        private readonly store: ArchiveStore,
        private readonly searchIndex: ArchiveSearchIndex,
        private readonly indexManager: IndexManager,
        private readonly ignored: IgnoredUpdates,
    ) { }

    async retractSubmission(submission: Submission, reason: string): Promise<ArchiveEntryData> {
        this.repo.requireGit();
        const entryData = await this.repo.withRepoLock(async () => {
            this.ignored.add(submission.getId());
            try {
                // Find archived entry in all channels
                const found = await this.store.findEntryBySubmissionId(submission.getId());
                if (!found) {
                    throw new Error(`Submission ${submission.getId()} not found in any archive channel`);
                }
                const { channel: foundChannel, entry: foundEntry, entryIndex: foundEntryIndex } = found;
                const entryData = foundEntry.getData();
                const entryPath = foundEntry.getFolderPath();

                await this.removeEntryFolder(entryPath);

                foundChannel.getData().entries.splice(foundEntryIndex, 1);
                await foundChannel.savePrivate();
                await this.repo.requireGit().add(foundChannel.getDataPath());

                await this.searchIndex.build();

                // Commit the removal
                await this.repo.commitStaged(`Retracted entry ${entryData.name} (${entryData.code}) from channel ${foundChannel.getData().name} (${foundChannel.getData().code})\nReason: ${reason || 'No reason provided'}`);

                // Now post to discord
                await this.removeDiscordPost(entryData, submission, reason);

                // Remove post
                updateSubmissionFromEntryData(submission, entryData, true);

                await submission.save();
                await this.repo.pushRecorded();

                await this.indexManager.deleteSubmissionIDForPostID(entryData.post?.threadId || '');

                return entryData;
            } finally {
                this.ignored.remove(submission.getId());
            }
        });

        // Takes the repository lock itself, so it starts once this transaction has released it.
        this.startPostDelete(entryData);
        return entryData;
    }

    async handlePostThreadDelete(thread: AnyThreadChannel): Promise<void> {
        const postId = thread.id;

        this.repo.requireGit();


        const submissionId = await this.indexManager.getSubmissionIDByPostID(postId);
        if (!submissionId || this.ignored.has(submissionId)) {
            return;
        }

        const deletedEntry = await this.repo.withRepoLock(async (): Promise<ArchiveEntryData | null> => {
            let deletedEntry: ArchiveEntryData | null = null;
            try {

                const found = await this.store.findEntryBySubmissionId(submissionId);
                if (!found) {
                    return null;
                }

                const entryPath = found.entry.getFolderPath();

                await this.removeEntryFolder(entryPath);

                found.channel.getData().entries.splice(found.entryIndex, 1);
                await found.channel.savePrivate();
                await this.repo.requireGit().add(found.channel.getDataPath());
                await this.indexManager.deleteSubmissionIDForPostID(postId);

                await this.searchIndex.build();

                // Commit the removal
                await this.repo.commitStaged(`Force deleted ${found.entry.getData().code} ${found.entry.getData().name} from channel ${found.channel.getData().name} (${found.channel.getData().code})`);
                deletedEntry = found.entry.getData();

                // check submission
                try {
                    const submission = await this.guildHolder.getSubmissionsManager().getSubmission(submissionId);
                    if (submission) {
                        updateSubmissionFromEntryData(submission, found.entry.getData(), true);
                        submission.getConfigManager().setConfig(SubmissionConfigs.STATUS, SubmissionStatus.RETRACTED);
                        submission.getConfigManager().setConfig(SubmissionConfigs.RETRACTION_REASON, 'Thread deleted');

                        // send message to the user
                        const channel = await submission.getSubmissionChannel();
                        if (channel) {
                            // quietBot: the panel shows the retraction and the owner is told by DM (below).
                            if (routeNotice(this.guildHolder, 'status', channel.id) === 'post') {
                                await Notifier.send('status', channel, {
                                    content: `Notice: The published post has been forcibly retracted because the thread was deleted.`
                                }).catch((e) => {
                                    console.error("Error notifying submission of forced retraction:", errorMessage(e));
                                });
                            }

                            await submission.save();
                            await submission.statusUpdated();
                            await tellOwnerOfStatus(submission, 'retracted');
                        }
                    }
                    this.guildHolder.logRetraction(found.entry.getData(), 'Thread deleted').catch(e => {
                        console.error("Error logging retraction:", e);
                    });
                } catch (e: any) {
                    console.error("Error updating submission config:", e.message);
                }

                await this.repo.pushRecorded();
            } catch (e) {
                console.error("Error handling post thread delete:", e);
            }
            return deletedEntry;
        });

        if (deletedEntry) {
            // Takes the repository lock itself, so it starts once this handler has released it.
            this.startPostDelete(deletedEntry);
        }
    }

    /**
     * Stages the removal of every file in an entry's folder (deleting any .DS_Store on the way, which is not
     * tracked) and deletes the folder. Requires the repository lock.
     */
    private async removeEntryFolder(entryPath: string): Promise<void> {
        // Remove all files inside the entry folder
        const files = [];
        const stack = [entryPath];
        while (stack.length > 0) {
            const currentPath = stack.pop();
            if (!currentPath) continue;
            const entries = await fs.readdir(currentPath, { withFileTypes: true });
            for (const entry of entries) {
                if (entry.name === '.DS_Store') {
                    // delete .DS_Store files
                    await fs.unlink(safeJoinPath(currentPath, entry.name));
                    continue; // Skip .DS_Store files
                }
                const fullPath = safeJoinPath(currentPath, entry.name);
                if (entry.isDirectory()) {
                    stack.push(fullPath);
                } else {
                    files.push(fullPath);
                }
            }
        }

        await this.repo.requireGit().rm(files);

        // delete folder
        await fs.rm(entryPath, { recursive: true, force: true });
    }

    /** Starts GuildHolder.onPostDelete (designer roles, references to the entry) without waiting for it. */
    private startPostDelete(entryData: ArchiveEntryData): void {
        this.guildHolder.onPostDelete(entryData).catch(e => {
            console.error("Error handling post delete:", e);
        });
    }

    private async removeDiscordPost(entryData: ArchiveEntryData, submission: Submission, reason?: string): Promise<void> {
        if (!entryData.post) {
            return; // No post to remove
        }

        const publishForumId = entryData.post.forumId;
        const publishForum = await submission.getGuildHolder().getGuild().channels.fetch(publishForumId).catch(() => null);
        if (!publishForum || publishForum.type !== ChannelType.GuildForum) {
            return; // Publish forum not found or is not a forum channel
        }
        const thread = await publishForum.threads.fetch(entryData.post.threadId).catch(() => null);
        if (!thread) {
            return; // Thread not found in publish forum
        }

        await thread.delete(reason || 'No reason provided').catch(e => {
            console.error("Error deleting thread:", e);
        });
    }
}
