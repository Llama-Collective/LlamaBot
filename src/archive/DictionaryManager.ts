import { ActionRowBuilder, AnyThreadChannel, ButtonBuilder, ButtonStyle, ChannelType, EmbedBuilder, Message, MessageFlags, Snowflake } from "discord.js";
import fs from "fs/promises";
import Path from "path";
import { GuildConfigs } from "../config/GuildConfigs.js";
import { GuildHolder } from "../GuildHolder.js";
import { DictionaryTermIndex, Reference, tagReferences, transformOutputWithReferencesForDiscord, MarkdownCharacterRegex, transformOutputWithReferencesForEmbeddings } from "../utils/ReferenceUtils.js";
import { ArchiveIndex, BasicDictionaryIndexEntry, IndexManager } from "./IndexManager.js";
import { RepositoryManager } from "./RepositoryManager.js";
import { Lock } from "../utils/Lock.js";
import { chunkArray, truncateStringWithEllipsis } from "../utils/Util.js";
import { EditDictionaryEntryButton } from "../components/buttons/EditDictionaryEntryButton.js";
import { buildDictionarySlug } from "../utils/SlugUtils.js";
import { base64ToInt8Array, EmbeddingsEntry, EmbeddingsSearchResult, generateDocumentEmbeddings, getClosestWithIndex, loadHNSWIndex, makeHNSWIndex } from "../llm/EmbeddingUtils.js";
import { type HierarchicalNSW } from 'hnswlib-node';
import { TemporaryCache } from "./TemporaryCache.js";
import { runDictionaryStorageMigration } from "./DictionaryStorageMigration.js";
import { safeJoinPath, safeWorkspacePath } from "../utils/SafePath.js";
import { writeFileAtomic } from "../utils/AtomicFile.js";
import { errorMessage } from "./GitUtils.js";
import { Notifier } from "../notify/Notifier.js";

export enum DictionaryEntryStatus {
    PENDING = "PENDING",
    APPROVED = "APPROVED",
    REJECTED = "REJECTED"
}

export type DictionaryEntry = {
    id: Snowflake;
    terms: string[];
    definition: string;
    threadURL: string;
    statusURL: string;
    status: DictionaryEntryStatus;
    statusMessageID?: Snowflake;
    updatedAt: number;
    references: Reference[];
    referencedBy: string[];
}

export class DictionaryManager {
    private indexManager?: IndexManager;

    /** Serialises creating entries for threads. Taken inside the repository lock when both are held, never around it. */
    private entryLock: Lock = new Lock('dictionary entry lock');

    private indexRebuildRequested: boolean = false;
    private indexRebuildTimeoutHandle: NodeJS.Timeout | null = null;
    private hnswIndexCache: TemporaryCache<HierarchicalNSW | null>;

    constructor(
        private guildHolder: GuildHolder,
        private folderPath: string,
        private submissionsFolderPath: string,
        private repositoryManager: RepositoryManager,
    ) {
        this.folderPath = safeWorkspacePath(folderPath);
        this.submissionsFolderPath = safeWorkspacePath(submissionsFolderPath);
        this.hnswIndexCache = new TemporaryCache<HierarchicalNSW | null>(5 * 60 * 1000, async () => {
            return await loadHNSWIndex(this.getHNSWIndexPath()).catch(() => null);
        });
    }

    async init() {
        await Promise.all([
            fs.mkdir(this.getEntriesPath(), { recursive: true }),
            fs.mkdir(this.getSubmissionEntriesPath(), { recursive: true }),
        ]);
    }

    /** Requires the repository lock. */
    async migrateLegacyStorageAndUpdateGit(): Promise<void> {
        const migration = await runDictionaryStorageMigration(
            this.getEntriesPath(),
            this.getSubmissionEntriesPath(),
            this.repositoryManager
        );

        if (migration.movedToRepository > 0 || migration.movedToSubmissions > 0 || migration.duplicatesResolved > 0) {
            console.log(
                `[DictionaryMigration] moved to repository: ${migration.movedToRepository}, moved to submissions: ${migration.movedToSubmissions}, duplicates resolved: ${migration.duplicatesResolved}`
            );
        }

        if (!migration.repositoryChanged) {
            return;
        }

        await this.repositoryManager.commitAndPush(
            `Migrated dictionary storage (to repo: ${migration.movedToRepository}, to submissions: ${migration.movedToSubmissions})`
        ).catch((e) => {
            console.error("Error committing dictionary storage migration:", errorMessage(e));
        });
    }

    getEntriesPath(): string {
        return safeJoinPath(this.folderPath, 'entries');
    }

    getSubmissionEntriesPath(): string {
        return safeJoinPath(this.submissionsFolderPath, 'entries');
    }

    getConfigPath(): string {
        return safeJoinPath(this.folderPath, 'config.json');
    }

    async getEntry(id: Snowflake): Promise<DictionaryEntry | null> {
        const repositoryEntry = await this.readEntryFromPath(this.getRepositoryEntryPath(id));
        if (repositoryEntry) {
            return repositoryEntry;
        }
        return this.readEntryFromPath(this.getSubmissionEntryPath(id));
    }

    private getRepositoryEntryPath(id: Snowflake): string {
        return safeJoinPath(this.getEntriesPath(), `${id}.json`);
    }

    private getSubmissionEntryPath(id: Snowflake): string {
        return safeJoinPath(this.getSubmissionEntriesPath(), `${id}.json`);
    }

    private async readEntryFromPath(entryPath: string): Promise<DictionaryEntry | null> {
        return fs.readFile(entryPath, 'utf-8')
            .then(data => this.hydrateEntry(JSON.parse(data) as DictionaryEntry))
            .catch(() => null);
    }

    private async fileExists(filePath: string): Promise<boolean> {
        return fs.access(filePath).then(() => true).catch(() => false);
    }

    private async writeEntryIfChanged(entryPath: string, entry: DictionaryEntry): Promise<boolean> {
        await fs.mkdir(Path.dirname(entryPath), { recursive: true });
        const content = JSON.stringify(entry, null, 2);
        const existing = await fs.readFile(entryPath, 'utf-8').catch(() => null);
        if (existing === content) {
            return false;
        }
        await writeFileAtomic(entryPath, content);
        return true;
    }

    private isApproved(entry: DictionaryEntry | null | undefined): boolean {
        return !!entry && entry.status === DictionaryEntryStatus.APPROVED;
    }

    private shouldRebuildIndex(oldEntry: DictionaryEntry | null, entry: DictionaryEntry): boolean {
        const oldApproved = this.isApproved(oldEntry);
        const newApproved = this.isApproved(entry);

        if (!oldEntry) {
            return newApproved;
        }

        if (oldApproved !== newApproved) {
            return true;
        }

        if (!newApproved) {
            return false;
        }

        return this.haveTermsChanged(oldEntry.terms, entry.terms)
            || oldEntry.definition !== entry.definition
            || oldEntry.updatedAt !== entry.updatedAt;
    }

    private shouldRequestRetagging(oldEntry: DictionaryEntry | null, entry: DictionaryEntry): boolean {
        const oldApproved = this.isApproved(oldEntry);
        const newApproved = this.isApproved(entry);

        if (!oldEntry) {
            return newApproved;
        }

        if (oldApproved !== newApproved) {
            return true;
        }

        if (!newApproved) {
            return false;
        }

        return this.haveTermsChanged(oldEntry.terms, entry.terms);
    }

    public haveTermsChanged(oldTerms: string[], newTerms: string[]): boolean {
        if (oldTerms.length !== newTerms.length) {
            return true;
        }
        const oldSet = new Set(oldTerms);
        const newSet = new Set(newTerms);
        if (oldSet.size !== newSet.size) {
            return true;
        }
        for (const term of oldSet) {
            if (!newSet.has(term)) {
                return true;
            }
        }
        return false;
    }

    public getDictionaryEmbeddingPath(): string {
        return safeJoinPath(this.folderPath, 'embeddings.json');
    }

    public getHNSWIndexPath(): string {
        return safeJoinPath(this.folderPath, 'hnsw.idx');
    }

    /** Rebuilds the dictionary config, embeddings and HNSW index and stages them. Requires the repository lock. */
    async rebuildIndexAndEmbeddings(): Promise<void> {
        this.repositoryManager.assertLockHeld('DictionaryManager.rebuildIndexAndEmbeddings');
        const configPath = this.getConfigPath();
        const entries = await this.listEntries();
        const approvedEntries = entries.filter(entry => entry.status === DictionaryEntryStatus.APPROVED);
        const approvedEntriesMap = new Map<Snowflake, DictionaryEntry>(approvedEntries.map(entry => [entry.id, entry]));
        const configData = {
            entries: approvedEntries.map(entry => {
                return {
                    id: entry.id,
                    terms: entry.terms,
                    summary: truncateStringWithEllipsis(entry.definition, 200),
                    updatedAt: entry.updatedAt,
                };
            })
        };
        await writeFileAtomic(configPath, JSON.stringify(configData, null, 2));
        await this.repositoryManager.add(configPath);

        const embeddings = await this.getEmbeddings();
        const embeddingsMap = new Map<string, EmbeddingsEntry>(embeddings.map(e => [e.identifier, e]));
        const seenCodes = new Set<string>();
        const toRefreshEmbeddings = new Set<string>();


        for (const entry of configData.entries) {
            const data = approvedEntriesMap.get(entry.id);
            if (!data) {
                continue;
            }
            seenCodes.add(entry.id);
            const existingEmbedding = embeddingsMap.get(entry.id);
            if (!existingEmbedding || existingEmbedding.updated_at !== data.updatedAt) {
                toRefreshEmbeddings.add(entry.id);
            }
        }

        // now handle embeddings refresh
        const embeddingsToDelete: string[] = [];
        for (const embeddingEntry of embeddings) {
            if (!seenCodes.has(embeddingEntry.identifier)) {
                embeddingsToDelete.push(embeddingEntry.identifier);
            }
        }

        for (const code of embeddingsToDelete) {
            embeddingsMap.delete(code);
        }

        const toRefreshEmbeddingsChunked = chunkArray(Array.from(toRefreshEmbeddings), 100);
        for (const chunk of toRefreshEmbeddingsChunked) {
            const entries = chunk
                .map(id => approvedEntriesMap.get(id))
                .filter((entry): entry is DictionaryEntry => entry !== undefined);


            // get text
            const texts = entries.map(entryData => {
                return "Terms: " + entryData.terms.join(", ") + `\nDefinition: ` + transformOutputWithReferencesForEmbeddings(entryData.definition, entryData.references);
            });

            const result = await generateDocumentEmbeddings(texts).catch((e) => {
                console.error("Error generating document embeddings for dictionary entries:", e);
                return null;
            });
            
            if (result === null) {
                continue;
            }

            for (let i = 0; i < entries.length; i++) {
                const entryData = entries[i];
                const embedding = result.embeddings[i];
                embeddingsMap.set(entryData.id, {
                    identifier: entryData.id,
                    updated_at: entryData.updatedAt,
                    embedding: embedding
                });
            }
        }

        if (toRefreshEmbeddings.size > 0 || embeddingsToDelete.length > 0) {
            const newEmbeddings = Array.from(embeddingsMap.values());
            await writeFileAtomic(this.getDictionaryEmbeddingPath(), JSON.stringify(newEmbeddings, null, 2));
            await this.repositoryManager.add(this.getDictionaryEmbeddingPath());
            await makeHNSWIndex(newEmbeddings.map(e => base64ToInt8Array(e.embedding)), this.getHNSWIndexPath());
            this.hnswIndexCache.clear();
            await this.repositoryManager.add(this.getHNSWIndexPath());
        }
    }

    public async getEmbeddings(): Promise<EmbeddingsEntry[]> {
        const embeddingPath = this.getDictionaryEmbeddingPath();
        return fs.readFile(embeddingPath, 'utf-8')
            .then(data => JSON.parse(data) as EmbeddingsEntry[])
            .catch(() => []);
    }

    public async getEmbeddingsIndex(): Promise<HierarchicalNSW | null> {
        return this.hnswIndexCache.get();
    }

    public async getClosest(embedding: Int8Array, numNeighbors: number): Promise<EmbeddingsSearchResult[]> {
        const [embeddings, index] = await Promise.all([
            this.getEmbeddings(),
            this.getEmbeddingsIndex()
        ]);

        if (!index || embeddings.length === 0) {
            return [];
        }
        
        return getClosestWithIndex(index, embeddings, embedding, numNeighbors);
    }

    public requestIndexRebuild(): void {
        this.indexRebuildRequested = true;
        if (this.indexRebuildTimeoutHandle) {
            clearTimeout(this.indexRebuildTimeoutHandle);
        }
        this.indexRebuildTimeoutHandle = setTimeout(() => {
            this.repositoryManager.withRepoLock(async () => {
                if (this.indexRebuildRequested) {
                    this.indexRebuildRequested = false;
                    await this.rebuildIndexAndEmbeddings().catch((e) => {
                        console.error("Error rebuilding dictionary index and embeddings:", e);
                    });

                    await this.repositoryManager.commitAndPush('Rebuilt dictionary index').catch((e) => {
                        console.error("Error committing rebuilt dictionary index:", errorMessage(e));
                    });
                }
            }).catch((e) => {
                console.error("Error rebuilding dictionary index:", e);
            });
        }, 30000);

    }

    /**
     * Writes an entry: an approved entry into the repository (staged), any other into the submissions folder (which
     * removes a repository copy). When the save touches the repository the caller must hold the repository lock; the
     * enclosing transaction commits what is staged. Returns whether the repository changed.
     */
    async saveEntry(entry: DictionaryEntry): Promise<boolean> {
        const oldEntry = await this.getEntry(entry.id);
        const repositoryEntryPath = this.getRepositoryEntryPath(entry.id);
        const submissionEntryPath = this.getSubmissionEntryPath(entry.id);
        const shouldStoreInRepository = entry.status === DictionaryEntryStatus.APPROVED;
        if (shouldStoreInRepository || await this.fileExists(repositoryEntryPath)) {
            this.repositoryManager.assertLockHeld('DictionaryManager.saveEntry');
        }

        let repositoryChanged = false;

        if (shouldStoreInRepository) {
            const wroteRepositoryEntry = await this.writeEntryIfChanged(repositoryEntryPath, entry);
            if (wroteRepositoryEntry) {
                await this.repositoryManager.add(repositoryEntryPath).catch(() => { });
                repositoryChanged = true;
            }

            if (await this.fileExists(submissionEntryPath)) {
                await fs.unlink(submissionEntryPath).catch(() => { });
            }
        } else {
            await this.writeEntryIfChanged(submissionEntryPath, entry);

            if (await this.fileExists(repositoryEntryPath)) {
                await this.repositoryManager.rm(repositoryEntryPath).catch(() => { });
                await fs.unlink(repositoryEntryPath).catch(() => { });
                repositoryChanged = true;
            }
        }

        const rebuildNeeded = this.shouldRebuildIndex(oldEntry, entry);
        if (rebuildNeeded) {
            this.invalidateDictionaryTermIndex();
        }
        if (repositoryChanged || rebuildNeeded) {
            this.requestIndexRebuild();
        }

        if (this.shouldRequestRetagging(oldEntry, entry)) {
            this.repositoryManager.getGuildHolder().requestRetagging();
        }

        return repositoryChanged;
    }

    /** Saves an entry and commits and pushes a repository change. Takes the repository lock. */
    async saveEntryAndPush(entry: DictionaryEntry): Promise<void> {
        await this.repositoryManager.withRepoLock(async () => {
            const repositoryChanged = await this.saveEntry(entry);
            if (!repositoryChanged) {
                return;
            }

            await this.repositoryManager.commitAndPush(`Updated dictionary entry ${entry.terms[0]}`).catch((e) => {
                console.error("Error committing dictionary entry:", errorMessage(e));
            });
        });
    }

    /**
     * Records a status message sent for an entry. The entry is re-read and only its status message ID changes, in a
     * transaction of its own that waits for the repository lock; callers inside or outside the lock do not wait.
     */
    private persistStatusMessageID(entryID: Snowflake, statusMessageID: Snowflake): void {
        this.repositoryManager.withRepoLock(async () => {
            const current = await this.getEntry(entryID);
            if (!current || current.statusMessageID === statusMessageID) {
                return;
            }
            current.statusMessageID = statusMessageID;
            if (await this.saveEntry(current)) {
                await this.repositoryManager.commitAndPush(`Updated dictionary entry ${current.terms[0]}`);
            }
        }).catch((e) => {
            console.error("Error saving dictionary status message:", e);
        });
    }

    /** Deletes an entry and commits and pushes. Takes the repository lock. */
    async deleteEntry(entry: DictionaryEntry): Promise<void> {
        await this.repositoryManager.withRepoLock(async () => {
            const repositoryEntryPath = this.getRepositoryEntryPath(entry.id);
            const submissionEntryPath = this.getSubmissionEntryPath(entry.id);
            const repositoryEntryExists = await this.fileExists(repositoryEntryPath);
            const submissionEntryExists = await this.fileExists(submissionEntryPath);

            if (repositoryEntryExists) {
                await this.repositoryManager.rm(repositoryEntryPath).catch(() => { });
                await fs.unlink(repositoryEntryPath).catch(() => { });
            }

            if (submissionEntryExists) {
                await fs.unlink(submissionEntryPath).catch(() => { });
            }

            if (!repositoryEntryExists) {
                return;
            }

            await fs.mkdir(this.getEntriesPath(), { recursive: true });
            await this.rebuildIndexAndEmbeddings();
            this.invalidateDictionaryTermIndex();

            await this.repositoryManager.add(this.getConfigPath()).catch(() => { });
            await this.repositoryManager.commitAndPush(`Deleted dictionary entry ${entry.terms[0]}`).catch((e) => {
                console.error("Error committing dictionary entry deletion:", errorMessage(e));
            });

            this.repositoryManager.getGuildHolder().requestRetagging();
        });
    }

    async listEntries(): Promise<DictionaryEntry[]> {
        const [repositoryEntries, submissionEntries] = await Promise.all([
            this.listEntriesInPath(this.getEntriesPath()),
            this.listEntriesInPath(this.getSubmissionEntriesPath()),
        ]);

        const merged = new Map<Snowflake, DictionaryEntry>();
        for (const entry of submissionEntries) {
            merged.set(entry.id, entry);
        }
        for (const entry of repositoryEntries) {
            merged.set(entry.id, entry);
        }

        return Array.from(merged.values());
    }

    async iterateEntries(callback: (entry: DictionaryEntry) => Promise<void>): Promise<void> {
        const entries = await this.listEntries();
        for (const entry of entries) {
            await callback(entry);
        }
    }

    private async listEntriesInPath(entriesPath: string): Promise<DictionaryEntry[]> {
        await fs.mkdir(entriesPath, { recursive: true });
        const files = await fs.readdir(entriesPath).catch(() => []);
        const entries: DictionaryEntry[] = [];
        for (const file of files) {
            if (!file.endsWith('.json')) {
                continue;
            }
            const entry = await this.readEntryFromPath(safeJoinPath(entriesPath, file));
            if (entry) {
                entries.push(entry);
            }
        }
        return entries;
    }

    async handleDictionaryMessage(message: Message) {
        if (!message.channel.isThread()) {
            return;
        }

        const dictionaryChannelId = this.guildHolder.getConfigManager().getConfig(GuildConfigs.DICTIONARY_CHANNEL_ID);
        if (!dictionaryChannelId || message.channel.parentId !== dictionaryChannelId) {
            return;
        }

        const thread = message.channel as AnyThreadChannel;
        await this.ensureEntryForThread(thread);
    }

    async ensureEntryForThread(thread: AnyThreadChannel): Promise<DictionaryEntry | null> {
        if (thread.parent?.type !== ChannelType.GuildForum) {
            return null;
        }

        const { entry, existed } = await this.entryLock.runExclusive(async (): Promise<{ entry: DictionaryEntry, existed: boolean }> => {
            const existing = await this.getEntry(thread.id);
            if (existing) {
                await this.ensureStatusMessage(existing, thread);
                return { entry: existing, existed: true };
            }

            const starterMessage = await thread.fetchStarterMessage().catch(() => null);
            const definition = starterMessage?.content.trim() ?? '';

            const terms = thread.name.replace(MarkdownCharacterRegex, '').split(',').map(t => t.trim()).filter(t => t.length > 0);
            const entry: DictionaryEntry = {
                id: thread.id,
                terms: terms,
                definition,
                threadURL: thread.url,
                statusURL: '',
                status: DictionaryEntryStatus.PENDING,
                updatedAt: Date.now(),
                references: await tagReferences(definition, [], this.guildHolder, thread.id).catch(() => []),
                referencedBy: [],
            };

            const statusMessage = await this.sendStatusMessage(thread, entry).catch((e) => {
                console.error("Error sending status message for new dictionary entry:", e);
                return null;
            });

            if (statusMessage) {
                entry.statusMessageID = statusMessage.id;
                entry.statusURL = statusMessage.url;
            }

            // A new entry is pending, so this writes the submissions folder only: no repository lock is needed.
            await this.saveEntry(entry).catch((e) => {
                console.error("Error saving new dictionary entry:", e);
            });
            return { entry, existed: false };
        });

        if (existed) {
            return entry;
        }

        await this.warnIfDuplicate(entry, thread);
        await this.applyStatusTag(entry, thread);

        return entry;
    }

    async ensureStatusMessage(entry: DictionaryEntry, thread?: AnyThreadChannel) {
        if (entry.statusMessageID) {
            return;
        }

        const targetThread = thread ?? await this.fetchThread(entry.id);
        if (!targetThread) {
            return;
        }

        const wasArchived = targetThread.archived;
        if (wasArchived) {
            await targetThread.setArchived(false).catch(() => { });
        }

        try {
            if (entry.statusMessageID) {
                const existing = await targetThread.messages.fetch(entry.statusMessageID).catch(() => null);
                if (existing) {
                    return;
                }
            }

            const statusMessage = await this.sendStatusMessage(targetThread, entry);
            if (statusMessage) {
                entry.statusMessageID = statusMessage.id;
                this.persistStatusMessageID(entry.id, statusMessage.id);
            }
        } finally {
            if (wasArchived) {
                await targetThread.setArchived(true).catch(() => { });
            }
        }
    }

    async updateStatusMessage(entry: DictionaryEntry, thread?: AnyThreadChannel) {
        const targetThread = thread ?? await this.fetchThread(entry.id);
        if (!targetThread) {
            return;
        }

        const wasArchived = targetThread.archived;
        if (wasArchived) {
            await targetThread.setArchived(false).catch(() => { });
        }

        try {
            const embed = this.buildStatusEmbed(entry);

            if (entry.statusMessageID) {
                const statusMessage = await targetThread.messages.fetch(entry.statusMessageID).catch(() => null);
                if (statusMessage) {
                    await statusMessage.edit({ embeds: [embed], components: this.buildStatusComponents(entry) }).catch((e) => {
                        console.error("Error editing status message for dictionary entry:", e);
                    });
                    await this.applyStatusTag(entry, targetThread);
                    return;
                }
            }

            const statusMessage = await this.sendStatusMessage(targetThread, entry);
            if (statusMessage) {
                entry.statusMessageID = statusMessage.id;
                this.persistStatusMessageID(entry.id, statusMessage.id);
            }
            await this.applyStatusTag(entry, targetThread);
        } catch (e) {
            console.error("Error updating status message for dictionary entry:", e);
        } finally {
            if (wasArchived) {
                await targetThread.setArchived(true).catch(() => { });
            }
        }
    }

    public async fetchThread(threadId: Snowflake): Promise<AnyThreadChannel | null> {
        const channel = await this.guildHolder.getGuild().channels.fetch(threadId).catch(() => null);
        if (!channel || !channel.isThread()) {
            return null;
        }
        return channel as AnyThreadChannel;
    }

    private async sendStatusMessage(thread: AnyThreadChannel, entry: DictionaryEntry) {
        if (!thread.isTextBased()) {
            return null;
        }
        const embed = this.buildStatusEmbed(entry);
        const message = await Notifier.send('panel', thread, { embeds: [embed], components: this.buildStatusComponents(entry), flags: [MessageFlags.SuppressNotifications] }).catch(() => null);
        if (message) {
            await message.pin().catch(() => { });
        }
        return message;
    }

    private buildStatusEmbed(entry: DictionaryEntry): EmbedBuilder {
        const embed = new EmbedBuilder();
        embed.setTitle(`Dictionary Entry: ${entry.terms[0] || 'Entry'}`);
        embed.setColor(this.statusToColor(entry.status));

        const def = transformOutputWithReferencesForDiscord(entry.definition, entry.references);
        embed.setDescription(truncateStringWithEllipsis(def || 'No definition provided yet.', 3500));

        embed.addFields(
            { name: 'Terms', value: truncateStringWithEllipsis(entry.terms.length ? entry.terms.join(', ') : 'None', 150), inline: false },
            { name: 'Status', value: this.statusLabel(entry.status), inline: true },
            { name: 'References', value: `${entry.referencedBy.length}`, inline: true },
            { name: 'Last Updated', value: `<t:${Math.floor((entry.updatedAt || Date.now()) / 1000)}:R>`, inline: true },
        );

        return embed;
    }

    private buildStatusComponents(entry: DictionaryEntry): ActionRowBuilder<ButtonBuilder>[] {
        const editButton = new EditDictionaryEntryButton().getBuilder(entry.id, entry.status === DictionaryEntryStatus.APPROVED);
        const row = new ActionRowBuilder<ButtonBuilder>()
            .addComponents(editButton);

        // check if website URL is configured
        const websiteURL = this.guildHolder.getConfigManager().getConfig(GuildConfigs.WEBSITE_URL);
        if (websiteURL && entry.status === DictionaryEntryStatus.APPROVED) {
            const postURLObj = new URL(websiteURL);
            const pathToAdd = `/dictionary/${buildDictionarySlug(entry.id, entry.terms)}`;
            postURLObj.pathname = postURLObj.pathname.endsWith('/') ? postURLObj.pathname.slice(0, -1) + pathToAdd : postURLObj.pathname + pathToAdd;
            const viewButton = new ButtonBuilder()
                .setLabel('View on Website')
                .setStyle(ButtonStyle.Link) // Link button
                .setURL(postURLObj.href);
            row.addComponents(viewButton);
        }

        return [row];
    }

    private statusToColor(status: DictionaryEntryStatus): number {
        switch (status) {
            case DictionaryEntryStatus.APPROVED:
                return 0x00ff00;
            case DictionaryEntryStatus.REJECTED:
                return 0xff0000;
            default:
                return 0x0099ff;
        }
    }

    private statusLabel(status: DictionaryEntryStatus): string {
        switch (status) {
            case DictionaryEntryStatus.APPROVED:
                return 'Approved';
            case DictionaryEntryStatus.REJECTED:
                return 'Rejected';
            default:
                return 'Pending';
        }
    }

    private hydrateEntry(raw: DictionaryEntry): DictionaryEntry {
        return {
            id: raw.id,
            terms: raw.terms || [],
            definition: raw.definition || '',
            threadURL: raw.threadURL || '',
            statusURL: raw.statusURL || '',
            status: raw.status || DictionaryEntryStatus.PENDING,
            statusMessageID: raw.statusMessageID,
            updatedAt: raw.updatedAt || Date.now(),
            references: raw.references || [],
            referencedBy: raw.referencedBy || []
        };
    }

    public setIndexManager(indexManager: IndexManager) {
        this.indexManager = indexManager;
    }

    public getIndexManager(): IndexManager {
        if (!this.indexManager) {
            throw new Error('IndexManager not initialized');
        }
        return this.indexManager;
    }

    public async getDictionaryTermIndex(): Promise<DictionaryTermIndex> {
        return this.getIndexManager().getDictionaryTermIndex();
    }

    public async getArchiveIndex(): Promise<ArchiveIndex> {
        return this.getIndexManager().getArchiveIndex();
    }

    public async getBasicDictionaryIndex(): Promise<BasicDictionaryIndexEntry[]> {
        return this.getIndexManager().getBasicDictionaryIndex();
    }

    public invalidateDictionaryTermIndex() {
        this.getIndexManager().invalidateDictionaryTermIndex();
        this.getIndexManager().invalidateBasicDictionaryIndex();
    }

    public invalidateArchiveIndex() {
        this.getIndexManager().invalidateArchiveIndex();
    }

    private async findDuplicateEntries(entry: DictionaryEntry): Promise<{
        matches: string[],
        entry: DictionaryEntry
    }[]> {
        const terms = await this.listEntries();

        const duplicates: {
            matches: string[],
            entry: DictionaryEntry
        }[] = [];

        const entryNormalizedTerms = entry.terms.map(t => t.toLowerCase().replace(MarkdownCharacterRegex, ''));

        terms.forEach(e => {
            if (e.id === entry.id) {
                return;
            }

            const matches: string[] = [];
            e.terms.forEach(t => {
                const normalized = t.toLowerCase().replace(MarkdownCharacterRegex, '');
                if (entryNormalizedTerms.includes(normalized)) {
                    matches.push(t);
                }
            });

            if (matches.length > 0 && e.id !== entry.id) {
                duplicates.push({ matches, entry: e });
            }
        });

        return duplicates;
    }

    public async warnIfDuplicate(entry: DictionaryEntry, thread?: AnyThreadChannel) {
        const targetThread = thread ?? await this.fetchThread(entry.id);
        if (!targetThread || !targetThread.isTextBased()) {
            return;
        }

        const duplicates = await this.findDuplicateEntries(entry);
        if (duplicates.length === 0) {
            return;
        }

        const lines: string[] = [];
        for (const dup of duplicates) {
            lines.push(`**${dup.matches.join(', ')}** in ${dup.entry.threadURL}`);
        }

        await Notifier.send('dictionary', targetThread, {
            content: `Potentially duplicate dictionary terms detected:\n${lines.join('\n')}`,
            flags: [MessageFlags.SuppressNotifications],
        }).catch(() => { });
    }

    private statusTagNameFor(status: DictionaryEntryStatus): string {
        switch (status) {
            case DictionaryEntryStatus.APPROVED:
                return 'Approved';
            case DictionaryEntryStatus.REJECTED:
                return 'Rejected';
            default:
                return 'Pending';
        }
    }

    private statusTagNames(): string[] {
        return ['Pending', 'Approved', 'Rejected'];
    }

    private async applyStatusTag(entry: DictionaryEntry, thread?: AnyThreadChannel) {
        const targetThread = thread ?? await this.fetchThread(entry.id);
        if (!targetThread || !targetThread.parent || targetThread.parent.type !== ChannelType.GuildForum) {
            return;
        }

        const parent = targetThread.parent;
        const desiredName = this.statusTagNameFor(entry.status);
        const desiredTag = parent.availableTags.find(tag => tag.name === desiredName);
        if (!desiredTag || !desiredTag.id) {
            return;
        }

        const wasArchived = targetThread.archived;
        if (wasArchived) {
            await targetThread.setArchived(false).catch(() => { });
        }

        try {
            const currentTags = new Set(targetThread.appliedTags || []);
            const removableTags = parent.availableTags
                .filter(tag => this.statusTagNames().includes(tag.name))
                .map(tag => tag.id)
                .filter(Boolean) as string[];

            let changed = false;
            for (const tagId of removableTags) {
                if (tagId !== desiredTag.id && currentTags.has(tagId)) {
                    currentTags.delete(tagId);
                    changed = true;
                }
            }
            if (!currentTags.has(desiredTag.id)) {
                currentTags.add(desiredTag.id);
                changed = true;
            }

            if (changed) {
                await targetThread.setAppliedTags(Array.from(currentTags)).catch(() => { });
            }
        } finally {
            if (wasArchived) {
                await targetThread.setArchived(true).catch(() => { });
            }
        }
    }
}
