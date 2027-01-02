import "./features/featureModules.js";
import { AnyThreadChannel, Guild, GuildAuditLogsEntry, GuildMember, Message, Role, PartialGuildMember, Snowflake, GuildChannel, PartialMessage } from "discord.js";
import { JSONSchema7 } from "ai";
import { Bot } from "./Bot.js";
import { ConfigManager } from "./config/ConfigManager.js";
import { GuildConfigs } from "./config/GuildConfigs.js";
import { SubmissionsManager } from "./submissions/SubmissionsManager.js";
import { RepositoryManager } from "./archive/RepositoryManager.js";
import { ArchiveEntryData } from "./archive/ArchiveEntry.js";
import { UserManager } from "./support/UserManager.js";
import { UserData } from "./support/UserData.js";
import { StyleInfo } from "./utils/MarkdownUtils.js";
import { UserSubscriptionManager } from "./config/UserSubscriptionManager.js";
import { AntiNukeManager } from "./support/AntiNukeManager.js";
import { DictionaryManager } from "./archive/DictionaryManager.js";
import { DiscordServersDictionary } from "./archive/DiscordServersDictionary.js";
import { GlobalTag, RepositoryConfigs } from "./archive/RepositoryConfigs.js";
import { PrivateFactBase } from "./archive/PrivateFactBase.js";
import { AliasManager } from "./support/AliasManager.js";
import { AntiSpamSystem } from "./support/AntiSpamSystem.js";
import { PublishCommitMessage } from "./submissions/Publish.js";
import { safeJoinPath } from "./utils/SafePath.js";
import { AltAccounts } from "./guild/AltAccounts.js";
import { ArchiveHooks } from "./guild/ArchiveHooks.js";
import { ArchiveLog } from "./guild/ArchiveLog.js";
import { AutoLookup } from "./guild/AutoLookup.js";
import { ChatService } from "./guild/ChatService.js";
import type { ToolUsage } from "./guild/ChatTools.js";
import { DesignerRoles } from "./guild/DesignerRoles.js";
import { EditorRotation } from "./guild/EditorRotation.js";
import { GlobalTagQueue } from "./guild/GlobalTagQueue.js";
import { GuildEvents } from "./guild/GuildEvents.js";
import { GuildLifecycle } from "./guild/GuildLifecycle.js";
import { getPostThumbnailURL } from "./guild/PostThumbnail.js";
import { ThanksService } from "./guild/ThanksService.js";

/**
 * GuildHolder holds one guild's state (config, submissions, repository, users) and is the facade its callers use.
 * The work is done by the services in guild/: events (GuildEvents), start-up, saving and daily tasks
 * (GuildLifecycle), the chat AI (ChatService), auto-lookup (AutoLookup), thanks and the helper role (ThanksService),
 * the designer role (DesignerRoles), alt accounts (AltAccounts), the archive log (ArchiveLog), what follows archive
 * changes (ArchiveHooks), editor rotation (EditorRotation) and queued global tag edits (GlobalTagQueue).
 */
export class GuildHolder {
    /**
     * The bot instance associated with this guild holder.
     */
    private bot: Bot;

    /**
     * The guild this holder is managing.
     */
    private guild: Guild;

    /**
     * The configuration for the guild.
     */
    private config: ConfigManager;
    /** State of the bot's own features (src/features/BotState.ts), in bot_state.json. */
    private botState: ConfigManager;

    /**
     * The submissions for this guild.
     */
    private submissions: SubmissionsManager;
    private dictionaryManager: DictionaryManager;

    /**
     * User Subscription manager
     */
    private userSubscriptionManager: UserSubscriptionManager;

    private discordServersDictionary: DiscordServersDictionary
    private globalDiscordServersDictionary: DiscordServersDictionary

    private repositoryManager: RepositoryManager;
    private userManager: UserManager;

    private antiNukeManager: AntiNukeManager;
    private antiSpamSystem: AntiSpamSystem;

    private privateFactBase: PrivateFactBase;
    private aliasManager: AliasManager;

    private readonly altAccounts: AltAccounts;
    private readonly archiveHooks: ArchiveHooks;
    private readonly archiveLog: ArchiveLog;
    private readonly autoLookup: AutoLookup;
    private readonly chat: ChatService;
    private readonly designerRoles: DesignerRoles;
    private readonly editorRotation: EditorRotation;
    private readonly events: GuildEvents;
    private readonly globalTagQueue: GlobalTagQueue;
    private readonly lifecycle: GuildLifecycle;
    private readonly thanks: ThanksService;

    /** The guild config's load. */
    private readonly loaded: Promise<void>;
    /** The whole initialization (see GuildLifecycle.initialize). */
    private readonly initialized: Promise<void>;

    /**
     * Creates a new GuildHolder instance.
     * @param bot The bot instance associated with this guild holder.
     * @param guild The guild this holder is managing.
     */
    constructor(bot: Bot, guild: Guild, globalDiscordServersDictionary: DiscordServersDictionary) {
        this.bot = bot;
        this.guild = guild;
        this.globalDiscordServersDictionary = globalDiscordServersDictionary;
        this.antiNukeManager = new AntiNukeManager(this);
        this.antiSpamSystem = new AntiSpamSystem(this);
        this.config = new ConfigManager(safeJoinPath(this.getGuildFolder(), 'config.json'));
        this.botState = new ConfigManager(safeJoinPath(this.getGuildFolder(), 'bot_state.json'));
        this.submissions = new SubmissionsManager(this, safeJoinPath(this.getGuildFolder(), 'submissions'));
        this.repositoryManager = new RepositoryManager(this, safeJoinPath(this.getGuildFolder(), 'archive'), this.globalDiscordServersDictionary);
        this.dictionaryManager = this.repositoryManager.getDictionaryManager();
        this.discordServersDictionary = this.repositoryManager.getDiscordServersDictionary();
        this.userManager = new UserManager(safeJoinPath(this.getGuildFolder(), 'users'));
        this.userSubscriptionManager = new UserSubscriptionManager(safeJoinPath(this.getGuildFolder(), 'subscriptions.json'));
        this.privateFactBase = new PrivateFactBase(safeJoinPath(this.getGuildFolder(), 'facts'));
        this.aliasManager = new AliasManager(safeJoinPath(this.getGuildFolder(), 'aliases.json'));

        // Services read the state above through this facade's getters, when they run.
        this.altAccounts = new AltAccounts(this);
        this.archiveLog = new ArchiveLog(this);
        this.autoLookup = new AutoLookup(this);
        this.chat = new ChatService(this, this.autoLookup);
        this.designerRoles = new DesignerRoles(this);
        this.archiveHooks = new ArchiveHooks(this, this.designerRoles);
        this.editorRotation = new EditorRotation(this);
        this.thanks = new ThanksService(this);
        this.globalTagQueue = new GlobalTagQueue(
            () => this.repositoryManager.getConfigManager().getConfig(RepositoryConfigs.GLOBAL_TAGS),
            (working, changes) => this.repositoryManager.applyGlobalTagChanges(working, changes),
        );
        this.events = new GuildEvents(this, {
            antiNuke: this.antiNukeManager,
            antiSpam: this.antiSpamSystem,
            altAccounts: this.altAccounts,
            autoLookup: this.autoLookup,
            chat: this.chat,
            designerRoles: this.designerRoles,
            thanks: this.thanks,
        });
        this.lifecycle = new GuildLifecycle(this, { antiSpam: this.antiSpamSystem, thanks: this.thanks });

        this.loaded = Promise.all([this.config.loadConfig(), this.botState.loadConfig()]).then(() => {
            // Set guild name and ID in the config
            this.config.setConfig(GuildConfigs.GUILD_NAME, guild.name);
            this.config.setConfig(GuildConfigs.GUILD_ID, guild.id);
        });
        this.initialized = this.lifecycle.initialize(this.loaded);
    }

    // --- Lifecycle (GuildLifecycle) ---------------------------------------------------------------------------------

    /** Resolves once the guild's config has loaded: before that, settings read as defaults. */
    public whenLoaded(): Promise<void> {
        return this.loaded;
    }

    /** Resolves once initialization has finished (successfully or not). */
    public whenInitialized(): Promise<void> {
        return this.initialized;
    }

    /**
     * Writes everything pending to disk: the guild config, cached submissions and the repository's state. Called on
     * shutdown and when the guild stops being served.
     */
    public flush(): Promise<void> {
        return this.lifecycle.flush(this.loaded);
    }

    /**
     * Called every second to perform periodic tasks.
     */
    public loop(): Promise<void> {
        return this.lifecycle.loop();
    }

    public dayTasks(): Promise<void> {
        return this.lifecycle.dayTasks();
    }

    public requestRetagging(value: boolean = true) {
        this.lifecycle.requestRetagging(value);
    }

    // --- State ------------------------------------------------------------------------------------------------------

    /**
     * Gets the guild ID for this guild holder.
     * @returns The Snowflake ID of the guild.
     */
    public getGuildId(): Snowflake {
        return this.guild.id;
    }

    public getDiscordServersDictionary(): DiscordServersDictionary {
        return this.discordServersDictionary;
    }

    /**
     * Gets the guild folder path for this guild holder.
     * @returns The path to the guild's configuration folder.
     */
    public getGuildFolder(): string {
        return safeJoinPath(process.cwd(), 'config', this.getGuildId());
    }

    public getSubmissionsChannelId(): Snowflake {
        return this.config.getConfig(GuildConfigs.SUBMISSION_CHANNEL_ID) as Snowflake;
    }

    public async updatePostChannelsCache() {
        await this.repositoryManager.getIndexManager().updateArchiveChannelsCache();
    }

    public getGuild(): Guild {
        return this.guild;
    }

    public getBot(): Bot {
        return this.bot;
    }

    public getAntiSpamSystem(): AntiSpamSystem {
        return this.antiSpamSystem;
    }

    /** State of the bot's own features (notice counts, AI spending, the board): see src/features/BotState.ts. */
    public getBotState(): ConfigManager {
        return this.botState;
    }

    public getConfigManager(): ConfigManager {
        return this.config;
    }

    public getSubmissionsManager(): SubmissionsManager {
        return this.submissions;
    }

    public getDictionaryManager(): DictionaryManager {
        return this.dictionaryManager;
    }

    public getRepositoryManager(): RepositoryManager {
        return this.repositoryManager;
    }

    public getSchema(): JSONSchema7 {
        return this.repositoryManager.getConfigManager().getConfig(RepositoryConfigs.POST_SCHEMA);
    }

    public getSchemaStyles(): Record<string, StyleInfo> {
        return this.repositoryManager.getConfigManager().getConfig(RepositoryConfigs.POST_STYLE);
    }

    public getUserManager(): UserManager {
        return this.userManager;
    }

    public getUserSubscriptionManager(): UserSubscriptionManager {
        return this.userSubscriptionManager;
    }

    public getAliasManager() {
        return this.aliasManager;
    }

    public getFactManager() {
        return this.privateFactBase;
    }

    // --- Discord events (GuildEvents) -------------------------------------------------------------------------------

    handleAuditLogEntry(entry: GuildAuditLogsEntry) {
        this.events.handleAuditLogEntry(entry);
    }

    public handleChannelCreate(channel: GuildChannel): Promise<void> {
        return this.events.handleChannelCreate(channel);
    }

    public handleChannelDelete(channel: GuildChannel): Promise<void> {
        return this.events.handleChannelDelete(channel);
    }

    handleRoleDelete(role: Role) {
        this.events.handleRoleDelete(role);
    }

    handleMemberAdd(member: GuildMember): Promise<void> {
        return this.events.handleMemberAdd(member);
    }

    handleMemberUpdate(oldMember: GuildMember | PartialGuildMember, newMember: GuildMember) {
        this.events.handleMemberUpdate(oldMember, newMember);
    }

    handleMemberRemove(member: GuildMember | PartialGuildMember) {
        this.events.handleMemberRemove(member);
    }

    /**
     * Handles a message received in the guild.
     */
    public handleMessage(message: Message): Promise<void> {
        return this.events.handleMessage(message);
    }

    public handleMessageUpdate(oldMessage: Message | PartialMessage, newMessage: Message): Promise<void> {
        return this.events.handleMessageUpdate(oldMessage, newMessage);
    }

    /**
     * Handles a message deletion in the guild.
     */
    public handleMessageDelete(message: Message | PartialMessage): Promise<void> {
        return this.events.handleMessageDelete(message);
    }

    /**
     * Handles a thread deletion in the guild.
     */
    public handleThreadDelete(thread: AnyThreadChannel): Promise<void> {
        return this.events.handleThreadDelete(thread);
    }

    public handleThreadUpdate(oldThread: AnyThreadChannel, newThread: AnyThreadChannel): Promise<void> {
        return this.events.handleThreadUpdate(oldThread, newThread);
    }

    public handleSubmissionMessage(message: Message): Promise<boolean> {
        return this.events.handleSubmissionMessage(message);
    }

    // --- Moderation, thanks and roles -------------------------------------------------------------------------------

    public scanMembersForAltAccounts(): Promise<{ total: number; flagged: GuildMember[] }> {
        return this.altAccounts.scanMembersForAltAccounts();
    }

    public getThanksService(): ThanksService {
        return this.thanks;
    }

    public checkHelper(userData: UserData, member?: GuildMember): Promise<void> {
        return this.thanks.checkHelper(userData, member);
    }

    public getNextEditorForRotation(): Promise<GuildMember | null> {
        return this.editorRotation.getNextEditorForRotation();
    }

    public getEditorRotation(): EditorRotation {
        return this.editorRotation;
    }

    public rebuildDesignerRoles(): Promise<void> {
        return this.designerRoles.rebuildDesignerRoles();
    }

    // --- Archive ----------------------------------------------------------------------------------------------------

    public getPostThumbnailURL(entryData: ArchiveEntryData): Promise<string | undefined> {
        return getPostThumbnailURL(this, entryData);
    }

    public logUpdate(oldEntryData: ArchiveEntryData | undefined, newEntryData: ArchiveEntryData, details?: PublishCommitMessage, cover?: Buffer): Promise<void> {
        return this.archiveLog.logUpdate(oldEntryData, newEntryData, details, cover);
    }

    public logRetraction(oldEntryData: ArchiveEntryData, reason: string, cover?: Buffer): Promise<void> {
        return this.archiveLog.logRetraction(oldEntryData, reason, cover);
    }

    public onPostAdd(entryData: ArchiveEntryData): Promise<void> {
        return this.archiveHooks.onPostAdd(entryData);
    }

    public onPostUpdate(oldEntryData: ArchiveEntryData, newEntryData: ArchiveEntryData): Promise<void> {
        return this.archiveHooks.onPostUpdate(oldEntryData, newEntryData);
    }

    /**
     * Runs after an entry left the archive. Must be called without the repository lock held: it takes the lock to
     * remove the references to the entry, and commits and pushes that change.
     */
    public onPostDelete(entryData: ArchiveEntryData): Promise<void> {
        return this.archiveHooks.onPostDelete(entryData);
    }

    // --- Global tags (GlobalTagQueue) -------------------------------------------------------------------------------

    public beginGlobalTagQueue() {
        this.globalTagQueue.begin();
    }

    public hasGlobalTagQueue(): boolean {
        return this.globalTagQueue.hasPending();
    }

    public getGlobalTagSnapshot(): GlobalTag[] {
        return this.globalTagQueue.getSnapshot();
    }

    public queueGlobalTagAdd(tag: GlobalTag) {
        this.globalTagQueue.add(tag);
    }

    public queueGlobalTagEdit(originalName: string, updatedTag: GlobalTag) {
        this.globalTagQueue.edit(originalName, updatedTag);
    }

    public queueGlobalTagRemove(tagName: string, deleteFromForums: boolean) {
        this.globalTagQueue.remove(tagName, deleteFromForums);
    }

    public applyGlobalTagQueue(): Promise<boolean> {
        return this.globalTagQueue.applyPending();
    }

    // --- Chat AI (ChatService) --------------------------------------------------------------------------------------

    public getLastToolUsages(): undefined | ToolUsage[] {
        return this.chat.getLastToolUsages();
    }
}
