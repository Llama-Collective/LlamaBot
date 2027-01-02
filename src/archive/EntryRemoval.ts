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
import { guardedRetraction } from "../support/RemovalLimits.js";
import { retirePost } from "./ArchivePost.js";
import { capturePostCover } from "../guild/PostThumbnail.js";
import { SubmissionStatus } from "../submissions/SubmissionStatus.js";
import { SubmissionConfigs } from "../submissions/SubmissionConfigs.js";
import type { Submission } from "../submissions/Submission.js";
import { safeJoinPath } from "../utils/SafePath.js";

export type EntryRetraction = { oldEntryData: ArchiveEntryData, cover?: Buffer };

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

    async retractSubmission(submission: Submission, reason: string): Promise<EntryRetraction> {
        this.repo.requireGit();
        const result = await guardedRetraction(this.guildHolder, () => this.repo.withRepoLock(async () => {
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
                const cover = await capturePostCover(foundEntry);

                await this.removeEntryFolder(entryPath);

                foundChannel.getData().entries.splice(foundEntryIndex, 1);
                await foundChannel.savePrivate();
                await this.repo.requireGit().add(foundChannel.getDataPath());

                await this.searchIndex.build();

                // Commit the removal
                await this.repo.commitStaged(`Retracted entry ${entryData.name} (${entryData.code}) from channel ${foundChannel.getData().name} (${foundChannel.getData().code})\nReason: ${reason || 'No reason provided'}`);

                // Keep the durable status and post link consistent, even during the Discord edit.
                updateSubmissionFromEntryData(submission, entryData, true);
                submission.getConfigManager().setConfig(SubmissionConfigs.STATUS, SubmissionStatus.RETRACTED);
                await submission.save();
                await this.retireDiscordPost(entryData, submission);
                await this.repo.pushRecorded();

                await this.indexManager.deleteSubmissionIDForPostID(entryData.post?.threadId || '');

                return { oldEntryData: entryData, cover };
            } finally {
                this.ignored.remove(submission.getId());
            }
        }));

        // Takes the repository lock itself, so it starts once this transaction has released it.
        this.startPostDelete(result.oldEntryData);
        return result;
    }

    async handlePostThreadDelete(thread: AnyThreadChannel): Promise<void> {
        // A Discord deletion is never authority to remove an archive entry. Republishing can
        // restore the post from Git. Keep the old index as a lookup for links to missing threads.
        const submissionId = await this.indexManager.getSubmissionIDByPostID(thread.id);
        if (submissionId && !this.ignored.has(submissionId)) {
            console.warn(`Archive thread ${thread.id} was deleted. Kept submission ${submissionId} published. Republish to restore the post.`);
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

    private async retireDiscordPost(entryData: ArchiveEntryData, submission: Submission): Promise<void> {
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

        if (thread.parentId !== publishForumId) return;
        await retirePost(thread, entryData.post, "This entry was retracted. The discussion is preserved.").catch(e => {
            console.error("Failed to mark the Discord post as retracted:", errorMessage(e));
        });
    }
}
