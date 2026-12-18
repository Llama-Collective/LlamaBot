import fs from "fs/promises";
import type { GuildHolder } from "../GuildHolder.js";
import { ArchiveChannelReference } from "./RepositoryConfigs.js";
import { ArchiveChannel, ArchiveEntryReference } from "./ArchiveChannel.js";
import { ArchiveEntry, ArchiveEntryData } from "./ArchiveEntry.js";
import { ArchiveComment, getCommentsFilePath, readCommentsFile } from "./ArchiveComments.js";
import { ArchiveRepository } from "./ArchiveRepository.js";
import { TemporaryCache } from "./TemporaryCache.js";
import { makeEntryReadMe } from "./ReadMeMaker.js";
import { Author } from "../submissions/Author.js";
import { SubmissionConfigs } from "../submissions/SubmissionConfigs.js";
import { areAuthorsSame, splitCode } from "../utils/Util.js";
import { safeJoinPath } from "../utils/SafePath.js";
import { writeFileAtomic } from "../utils/AtomicFile.js";

/** An archived entry with the channel it is filed in. */
export type FoundEntry = {
    channelRef: ArchiveChannelReference,
    channel: ArchiveChannel,
    entry: ArchiveEntry,
    entryRef: ArchiveEntryReference,
    entryIndex: number
};

/** The archive's files: channels.json, each channel's entries, entry READMEs, and statistics over them. */
export class ArchiveStore {
    private channelsCache: TemporaryCache<ArchiveChannelReference[]>;

    constructor(
        private readonly guildHolder: GuildHolder,
        private readonly folderPath: string,
        private readonly repo: ArchiveRepository,
    ) {
        this.channelsCache = new TemporaryCache<ArchiveChannelReference[]>(10 * 60 * 1000, async () => {
            return this.loadChannelReferencesFromFile();
        });
    }

    private loadChannelReferencesFromFile(): Promise<ArchiveChannelReference[]> {
        const channelsPath = this.getChannelsFilePath();
        return fs.readFile(channelsPath, 'utf-8').then(data => JSON.parse(data) as ArchiveChannelReference[]).catch(() => []);
    }

    private getChannelsFilePath(): string {
        return safeJoinPath(this.folderPath, 'channels.json');
    }

    async getChannelReferences(): Promise<ArchiveChannelReference[]> {
        return this.channelsCache.get();
    }

    /** Writes channels.json and stages it. Requires the repository lock. */
    async setChannelReferences(references: ArchiveChannelReference[]): Promise<void> {
        this.repo.assertLockHeld('RepositoryManager.setChannelReferences');
        const channelsPath = this.getChannelsFilePath();
        await writeFileAtomic(channelsPath, JSON.stringify(references, null, 2));
        this.channelsCache.set(references);
        await this.repo.getGit()?.add(channelsPath);
    }

    /** The folder of a channel, from its reference. */
    getChannelPath(channelRef: ArchiveChannelReference): string {
        return safeJoinPath(this.folderPath, channelRef.path);
    }

    async iterateAllEntries(callback: (entry: ArchiveEntry, entryRef: ArchiveEntryReference, channelRef: ArchiveChannelReference, channel: ArchiveChannel) => Promise<void>): Promise<void> {
        const channelReferences = await this.getChannelReferences();
        for (const channelRef of channelReferences) {
            const channelPath = this.getChannelPath(channelRef);
            const archiveChannel = await ArchiveChannel.fromFolder(channelPath);
            if (!archiveChannel) {
                console.warn(`Channel ${channelRef.name} (${channelRef.id}) not found in repository`);
                continue;
            }
            const entries = archiveChannel.getData().entries;
            for (const entryRef of entries) {
                const entryPath = safeJoinPath(channelPath, entryRef.path);
                const entry = await ArchiveEntry.fromFolder(entryPath);
                if (!entry) {
                    console.warn(`Entry ${entryRef.code} not found in repository`);
                    continue;
                }
                await callback(entry, entryRef, channelRef, archiveChannel);
            }
        }
    }

    async findEntryBySubmissionId(submissionId: string): Promise<null | FoundEntry> {
        const channelReferences = await this.getChannelReferences();
        for (const channelRef of channelReferences) {
            const channelPath = this.getChannelPath(channelRef);
            const archiveChannel = await ArchiveChannel.requireFromFolder(channelPath);
            const entries = archiveChannel.getData().entries;
            const entryIndex = entries.findIndex(e => e.id === submissionId);
            if (entryIndex !== -1) {
                const entryRef = entries[entryIndex];
                const entryPath = safeJoinPath(channelPath, entryRef.path);
                const entry = await ArchiveEntry.fromFolder(entryPath);
                if (!entry) {
                    continue; // Skip if entry could not be loaded
                }
                return {
                    channelRef,
                    channel: archiveChannel,
                    entry,
                    entryRef,
                    entryIndex
                };
            }
        }

        return null;
    }

    async getEntryByPostCode(submissionCode: string): Promise<null | FoundEntry> {
        submissionCode = submissionCode.toUpperCase();

        const {
            channelCode,
        } = splitCode(submissionCode);

        const channelReferences = await this.getChannelReferences();
        const channelRef = channelReferences.find(c => c.code === channelCode);
        if (!channelRef) {
            return null;
        }

        const channelPath = this.getChannelPath(channelRef);
        const archiveChannel = await ArchiveChannel.requireFromFolder(channelPath);
        const entries = archiveChannel.getData().entries;
        const entryIndex = entries.findIndex(e => e.code === submissionCode);
        if (entryIndex !== -1) {
            const entryRef = entries[entryIndex];
            const entryPath = safeJoinPath(channelPath, entryRef.path);
            const entry = await ArchiveEntry.fromFolder(entryPath);
            if (!entry) {
                return null; // Skip if entry could not be loaded
            }
            return {
                channelRef,
                channel: archiveChannel,
                entry,
                entryRef,
                entryIndex
            };
        }
        return null;
    }

    async getEntriesByAuthor(author: Author, endorsers: boolean = false): Promise<ArchiveEntryData[]> {
        const entries: ArchiveEntryData[] = [];
        const channelRefs = await this.getChannelReferences();
        for (const channelRef of channelRefs) {
            const channelPath = this.getChannelPath(channelRef);
            const archiveChannel = await ArchiveChannel.requireFromFolder(channelPath);
            for (const entryRef of archiveChannel.getData().entries) {
                const entryPath = safeJoinPath(channelPath, entryRef.path);
                const entry = await ArchiveEntry.fromFolder(entryPath);
                if (!entry) {
                    continue; // Skip if entry cannot be loaded
                }
                const entryData = entry.getData();
                const compareAuthors = endorsers ? entryData.endorsers : entryData.authors;
                if (compareAuthors.some(otherAuthor => {
                    return areAuthorsSame(otherAuthor, author);
                })) {
                    entries.push(entryData);
                }
            }
        }
        return entries;
    }

    /** Writes the entry's README.md from its data and comments and returns its path (not staged). */
    async updateEntryReadme(entry: ArchiveEntry): Promise<string> {
        const entryData = entry.getData();
        const readmePath = safeJoinPath(entry.getFolderPath(), 'README.md');

        // Generate the README content
        let comments: ArchiveComment[] = [];
        try {
            comments = (await readCommentsFile(getCommentsFilePath(entry.getFolderPath()))) ?? [];
        } catch (e) {
            console.error("Error reading comments file:", e);
        }
        const readmeContent = makeEntryReadMe(entryData, comments, this.guildHolder.getSchemaStyles());

        // Write the README file
        await writeFileAtomic(readmePath, readmeContent);
        return readmePath
    }

    async getArchiveStats(): Promise<{ numPosts: number, numSubmissions: number }> {
        let numPosts = 0;

        const channelRefs = await this.getChannelReferences();
        for (const channelRef of channelRefs) {
            const channelPath = this.getChannelPath(channelRef);
            const archiveChannel = await ArchiveChannel.requireFromFolder(channelPath);
            numPosts += archiveChannel.getData().entries.length;
        }

        const numSubmissions = (await this.guildHolder.getSubmissionsManager().getSubmissionsList()).length;

        return {
            numPosts,
            numSubmissions
        };
    }

    async getUserArchiveStats(user: Author): Promise<{ numPosts: number, numSubmissions: number, numEndorsed: number }> {
        let numPosts = 0;
        let numEndorsed = 0;

        const channelRefs = await this.getChannelReferences();
        for (const channelRef of channelRefs) {
            const channelPath = this.getChannelPath(channelRef);
            const archiveChannel = await ArchiveChannel.requireFromFolder(channelPath);
            for (const entryRef of archiveChannel.getData().entries) {
                const entryPath = safeJoinPath(channelPath, entryRef.path);
                const entry = await ArchiveEntry.fromFolder(entryPath);
                if (!entry) {
                    continue; // Skip if entry cannot be loaded
                }
                const entryData = entry.getData();
                if (entryData.authors.some(a => areAuthorsSame(a, user))) {
                    numPosts++;
                }
                if (entryData.endorsers.some(a => areAuthorsSame(a, user))) {
                    numEndorsed++;
                }
            }
        }

        let numSubmissions = 0;
        const submissions = await this.guildHolder.getSubmissionsManager().getSubmissionsList();
        for (const submissionId of submissions) {
            const submission = await this.guildHolder.getSubmissionsManager().getSubmission(submissionId);
            if (!submission) {
                continue; // Skip if submission cannot be loaded
            }
            const authors = submission.getConfigManager().getConfig(SubmissionConfigs.AUTHORS) || [];
            if (authors.some(a => areAuthorsSame(a, user))) {
                numSubmissions++;
            }
        }
        return {
            numPosts,
            numSubmissions,
            numEndorsed
        };
    }
}
