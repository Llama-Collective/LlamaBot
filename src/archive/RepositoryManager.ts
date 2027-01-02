import { GuildHolder } from "../GuildHolder.js";
import { ConfigManager } from "../config/ConfigManager.js";
import { AnyThreadChannel, ForumChannel, Message, PartialMessage, Snowflake } from "discord.js";
import { ArchiveChannelReference, GlobalTag, RepositoryConfigs } from "./RepositoryConfigs.js";
import { ArchiveEntry, ArchiveEntryData } from "./ArchiveEntry.js";
import type { Submission } from "../submissions/Submission.js";
import { ArchiveChannel, ArchiveEntryReference } from "./ArchiveChannel.js";
import { Author } from "../submissions/Author.js";
import { DictionaryManager } from "./DictionaryManager.js";
import { IndexManager } from "./IndexManager.js";
import { DiscordServersDictionary } from "./DiscordServersDictionary.js";
import { EmbeddingsSearchResult } from "../llm/EmbeddingUtils.js";
import { PublishCommitMessage } from "../submissions/Publish.js";
import { safeJoinPath, safeWorkspacePath } from "../utils/SafePath.js";
import { errorMessage } from "./GitUtils.js";
import { ArchiveRepository } from "./ArchiveRepository.js";
import { ArchiveStore, FoundEntry } from "./ArchiveStore.js";
import { ArchiveSearchIndex } from "./ArchiveSearchIndex.js";
import { AddOrUpdateEntryOptions, EntryPublisher, EntryUpdate, MoveAttachments, updateSubmissionFromEntryData } from "./EntryPublisher.js";
import { EntryRemoval, type EntryRetraction } from "./EntryRemoval.js";
import { ArchiveCommentSync } from "./ArchiveCommentSync.js";
import { ArchiveTagSync } from "./ArchiveTagSync.js";
import { ArchiveChannelSetup } from "./ArchiveChannelSetup.js";
import { IgnoredUpdates } from "./IgnoredUpdates.js";

/**
 * A guild's archive repository. A facade over the services that do the work: ArchiveRepository (git, the repository
 * lock, commits and pushes), ArchiveStore (channels and entries on disk), ArchiveSearchIndex (persistent.idx and the
 * embeddings), EntryPublisher (publishing and republishing), EntryRemoval (retraction and deleted threads),
 * ArchiveCommentSync (thread comments), ArchiveTagSync (forum tags) and ArchiveChannelSetup (the archive channels).
 */
export class RepositoryManager {
    public folderPath: string;
    private configManager: ConfigManager;
    private guildHolder: GuildHolder;
    private dictionaryManager: DictionaryManager;
    private indexManager: IndexManager;
    private discordServersDictionary: DiscordServersDictionary;
    private repo: ArchiveRepository;
    private store: ArchiveStore;
    private searchIndex: ArchiveSearchIndex;
    private publisher: EntryPublisher;
    private removal: EntryRemoval;
    private comments: ArchiveCommentSync;
    private tags: ArchiveTagSync;
    private channelSetup: ArchiveChannelSetup;

    constructor(guildHolder: GuildHolder, folderPath: string, globalDiscordServersDictionary?: DiscordServersDictionary) {
        this.guildHolder = guildHolder;
        this.folderPath = safeWorkspacePath(folderPath);
        this.configManager = new ConfigManager(this.getConfigFilePath());
        this.dictionaryManager = new DictionaryManager(
            this.guildHolder,
            safeJoinPath(this.folderPath, 'dictionary'),
            safeJoinPath(this.guildHolder.getGuildFolder(), 'dictionary_submissions'),
            this
        );
        this.indexManager = new IndexManager(this.dictionaryManager, this, this.folderPath);
        this.dictionaryManager.setIndexManager(this.indexManager);
        this.discordServersDictionary = new DiscordServersDictionary(this.folderPath, this, globalDiscordServersDictionary);

        const ignored = new IgnoredUpdates();
        this.repo = new ArchiveRepository(this.guildHolder, this.folderPath);
        this.store = new ArchiveStore(this.guildHolder, this.folderPath, this.repo);
        this.searchIndex = new ArchiveSearchIndex(this.folderPath, this.repo, this.store, this.configManager);
        this.publisher = new EntryPublisher(this.guildHolder, this.folderPath, this.repo, this.store, this.searchIndex, this.dictionaryManager, this.indexManager, ignored);
        this.removal = new EntryRemoval(this.guildHolder, this.repo, this.store, this.searchIndex, this.indexManager, ignored);
        this.comments = new ArchiveCommentSync(this.guildHolder, this.repo, this.store, this.indexManager, ignored);
        this.tags = new ArchiveTagSync(this.guildHolder, this.folderPath, this.repo, this.store, this.searchIndex, this.dictionaryManager, this.indexManager, this.configManager, this.getConfigFilePath(), ignored);
        this.channelSetup = new ArchiveChannelSetup(this.guildHolder, this.folderPath, this.repo, this.store, this.searchIndex, this.publisher, this.dictionaryManager, this.configManager, this.getConfigFilePath());
    }

    private getConfigFilePath(): string {
        return safeJoinPath(this.folderPath, 'config.json');
    }

    public async configChanged() {
        await this.withRepoLock(async () => {
            await this.configManager.saveConfig();
            await this.commitAndPush('Updated repository configuration', this.getConfigFilePath()).catch((e) => {
                console.error("Error committing repository configuration:", errorMessage(e));
            });
        });
    }

    async init() {
        await this.withRepoLock(async () => {
            await this.repo.open(() => this.configManager.getConfig(RepositoryConfigs.LFS_EXTENSIONS));

            // Load the config manager
            await this.configManager.loadConfig();

            // set branch name
            await this.repo.readBranchName();

            // Also rewrites an origin left with a token in its URL by earlier versions to the token-free URL.
            await this.repo.pushRecorded();

            await this.dictionaryManager.init();
        });

        await this.indexManager.getPostToSubmissionIndex();
    }

    // Repository plumbing (ArchiveRepository)

    /** Stages paths. Requires the repository lock; the enclosing transaction commits them. Errors are ignored. */
    public async add(paths: string | string[]) {
        await this.repo.add(paths);
    }

    /** Stages the removal of paths. Requires the repository lock; the enclosing transaction commits. Errors are ignored. */
    public async rm(paths: string | string[]) {
        await this.repo.rm(paths);
    }

    /**
     * Runs `work` holding the repository lock, which is released however `work` ends. The lock is not reentrant:
     * `work` must not call withRepoLock (or a method that takes the lock) again; it calls the methods documented as
     * requiring the lock instead.
     */
    public withRepoLock<T>(work: () => Promise<T>): Promise<T> {
        return this.repo.withRepoLock(work);
    }

    /** Throws unless the calling code runs inside withRepoLock. */
    public assertLockHeld(operation: string): void {
        this.repo.assertLockHeld(operation);
    }

    /** Stages `paths`, commits everything staged and pushes (see ArchiveRepository.commitAndPush). Requires the lock. */
    public async commitAndPush(message: string, paths?: string | string[]): Promise<boolean> {
        return this.repo.commitAndPush(message, paths);
    }

    /**
     * Commits everything staged with `message` (nothing happens if nothing is staged). Requires the repository lock.
     * Prefer commitAndPush, which also pushes; this is for a transaction that makes several commits.
     */
    public async commit(message: string): Promise<void> {
        await this.repo.commit(message);
    }

    /**
     * Pushes the branch to origin. Requires the repository lock. A failure is recorded (getLastPushError) and
     * thrown with credentials redacted; transactions use commitAndPush instead, which does not throw on push.
     */
    public async push(): Promise<void> {
        await this.repo.push();
    }

    /** Updates the remote to the token-free URL and pushes. Takes the repository lock. Throws a redacted error. */
    public async updateRemoteAndPush(): Promise<void> {
        await this.withRepoLock(() => this.push());
    }

    /** Points origin at the configured repository's token-free URL. Requires the repository lock. */
    async updateRemote(): Promise<{ owner: string, project: string }> {
        return this.repo.updateRemote();
    }

    /** The last push failure (time and redacted message), or null if the last push succeeded. */
    public getLastPushError(): { at: number, message: string } | null {
        return this.repo.getLastPushError();
    }

    public getBranchName(): string {
        return this.repo.getBranchName();
    }

    public isReady(): boolean {
        return this.repo.isReady();
    }

    // Channels and entries (ArchiveStore)

    public async getChannelReferences(): Promise<ArchiveChannelReference[]> {
        return this.store.getChannelReferences();
    }

    public async iterateAllEntries(callback: (entry: ArchiveEntry, entryRef: ArchiveEntryReference, channelRef: ArchiveChannelReference, channel: ArchiveChannel) => Promise<void>) {
        await this.store.iterateAllEntries(callback);
    }

    async findEntryBySubmissionId(submissionId: string): Promise<null | FoundEntry> {
        return this.store.findEntryBySubmissionId(submissionId);
    }

    async getEntryByPostCode(submissionCode: string): Promise<null | FoundEntry> {
        return this.store.getEntryByPostCode(submissionCode);
    }

    public async getEntriesByAuthor(author: Author, endorsers: boolean = false): Promise<ArchiveEntryData[]> {
        return this.store.getEntriesByAuthor(author, endorsers);
    }

    public async getArchiveStats(): Promise<{ numPosts: number, numSubmissions: number }> {
        return this.store.getArchiveStats();
    }

    public async getUserArchiveStats(user: Author): Promise<{ numPosts: number, numSubmissions: number, numEndorsed: number }> {
        return this.store.getUserArchiveStats(user);
    }

    // Search (ArchiveSearchIndex)

    public async getClosest(embedding: Int8Array, numNeighbors: number): Promise<EmbeddingsSearchResult[]> {
        return this.searchIndex.getClosest(embedding, numNeighbors);
    }

    /** Rebuilds persistent.idx and the embeddings and stages them. Requires the repository lock. */
    public async buildPersistentIndexAndEmbeddings() {
        await this.searchIndex.build();
    }

    public async rebuildIndexesAndEmbeddings() {
        await this.withRepoLock(async () => {
            await this.searchIndex.build().catch(() => { });
            await this.dictionaryManager.rebuildIndexAndEmbeddings().catch(() => { });
            await this.commitAndPush('Rebuilt persistent index and embeddings').catch((e) => {
                console.error("Error committing rebuilt indexes:", errorMessage(e));
            });
        });
    }

    // Publishing (EntryPublisher)

    /** Publishes a submission's current revision and commits and pushes it. Takes the repository lock. */
    async addOrUpdateEntryFromSubmission(
        submission: Submission,
        forceNew: boolean,
        reprocessImages: boolean,
        details?: PublishCommitMessage,
        statusCallback?: (status: string) => Promise<void>
    ): Promise<EntryUpdate> {
        return this.publisher.addOrUpdateEntryFromSubmission(submission, forceNew, reprocessImages, details, statusCallback);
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
        return this.publisher.addOrUpdateEntryFromData(newEntryData, archiveChannelId, options, moveAttachments, statusCallback);
    }

    public updateSubmissionFromEntryData(submission: Submission, entryData?: ArchiveEntryData, removed: boolean = false) {
        updateSubmissionFromEntryData(submission, entryData, removed);
    }

    // Removal (EntryRemoval)

    async retractSubmission(submission: Submission, reason: string): Promise<EntryRetraction> {
        return this.removal.retractSubmission(submission, reason);
    }

    public async handlePostThreadDelete(thread: AnyThreadChannel) {
        await this.removal.handlePostThreadDelete(thread);
    }

    // Comments (ArchiveCommentSync)

    public async handlePostOrUpdateMessage(message: Message) {
        await this.comments.handlePostOrUpdateMessage(message);
    }

    public async handlePostMessageDelete(message: Message | PartialMessage) {
        await this.comments.handlePostMessageDelete(message);
    }

    // Tags (ArchiveTagSync)

    public async handlePostThreadUpdate(_oldThread: AnyThreadChannel, thread: AnyThreadChannel) {
        await this.tags.handlePostThreadUpdate(thread);
    }

    public async restoreTags(): Promise<void> {
        await this.tags.restoreTags();
    }

    public async deleteTag(name: string): Promise<void> {
        await this.tags.deleteTag(name);
    }

    /**
     * Synchronize global tags to all archive forum channels in Discord, ensuring
     * global tags appear first (preserving the order in config), then any
     * channel-specific tags. Options allow preserving tag IDs on rename and
     * choosing which removed globals should also be deleted from forums.
     */
    public async applyGlobalTagChanges(
        newGlobalTags: GlobalTag[],
        options?: { renamedFromMap?: Map<string, string>, deleteRemovedTagNames?: Iterable<string> }
    ): Promise<void> {
        await this.tags.applyGlobalTagChanges(newGlobalTags, options);
    }

    // Channels (ArchiveChannelSetup)

    async setupArchives(channels: ForumChannel[]) {
        await this.channelSetup.setupArchives(channels);
    }

    // Configuration and collaborators

    async save() {
        await this.configManager.saveConfig();
    }

    public getConfigManager(): ConfigManager {
        return this.configManager;
    }

    public getDictionaryManager(): DictionaryManager {
        return this.dictionaryManager;
    }

    public getIndexManager(): IndexManager {
        return this.indexManager;
    }

    public getDiscordServersDictionary(): DiscordServersDictionary {
        return this.discordServersDictionary;
    }

    public getGuildHolder(): GuildHolder {
        return this.guildHolder;
    }
}
