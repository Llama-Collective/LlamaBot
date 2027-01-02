import { withJob } from "../staff/Jobs.js";
import type { SessionDecision } from "../crea/CreaPublish.js";
import { runMessageHooks, runStartHooks } from "./SubmissionHooks.js";
import { AnyThreadChannel, Message, RESTJSONErrorCodes, Snowflake, TextThreadChannel } from "discord.js";
import { GuildHolder } from "../GuildHolder.js";
import { ConfigManager } from "../config/ConfigManager.js";
import { SubmissionConfigs } from "./SubmissionConfigs.js";
import { Attachment, BaseAttachment } from "./Attachment.js";
import type { Image } from "./Image.js";
import { RevisionManager } from "./RevisionManager.js";
import { DiscordAuthor } from "./Author.js";
import { PublishCommitMessage } from "./Publish.js";
import { safeJoinPath, safeWorkspacePath } from "../utils/SafePath.js";
import { WorkQueue } from "../utils/WorkQueue.js";
import { SubmissionAuthors } from "./SubmissionAuthors.js";
import { SubmissionExtraction } from "./SubmissionExtraction.js";
import { areEndorsersRequired, getRequiredEndorsementsCount, isPublishable, statusUpdated } from "./SubmissionFlow.js";
import { SubmissionMedia, type ReviewedMedia } from "./SubmissionMedia.js";
import { sendNotificationsToSubscribers } from "./SubmissionNotifications.js";
import { checkStatusMessage, updateTags } from "./SubmissionPanel.js";
import { SubmissionPublishing } from "./SubmissionPublishing.js";
import type { ConversationSource } from "./SubmissionState.js";
import type { SubmissionRecords } from "../utils/MarkdownUtils.js";

/**
 * One submission thread: its settings (submission.json), draft and files. This is the facade every handler uses;
 * the work is in SubmissionExtraction (the AI's first draft), SubmissionFlow (status, publishability, the panel's
 * refresh), SubmissionPanel, SubmissionNotifications, SubmissionMedia (images and attachments), SubmissionAuthors
 * and SubmissionPublishing. Handlers run one at a time through run().
 */
export class Submission {
    private guildHolder: GuildHolder;
    private id: Snowflake;
    private folderPath: string;
    private config: ConfigManager;
    private revisions: RevisionManager;
    public lastAccessed: number = Date.now();

    private readonly extraction: SubmissionExtraction;
    private readonly media: SubmissionMedia;
    private readonly authors: SubmissionAuthors;
    private readonly publishing: SubmissionPublishing;

    constructor(
        guildHolder: GuildHolder,
        id: Snowflake,
        folderPath: string,
    ) {
        this.guildHolder = guildHolder;
        this.id = id;
        this.folderPath = safeWorkspacePath(folderPath);
        this.config = new ConfigManager(safeJoinPath(this.folderPath, 'submission.json'));
        this.config.setChangeListener(() => this.testSelection(), selection => this.recheckTestFiles(selection));
        this.revisions = new RevisionManager(this, safeJoinPath(this.folderPath, 'revisions'));

        this.extraction = new SubmissionExtraction(this);
        this.media = new SubmissionMedia(this);
        this.authors = new SubmissionAuthors(this);
        this.publishing = new SubmissionPublishing(this);
    }

    /**
     * Called when the submission is created from nothing
     */
    public async init(conversation?: { source: ConversationSource; records: SubmissionRecords }) {
        // Set initial config values
        const channel = await this.getSubmissionChannel(true);
        if (channel) {
            this.config.setConfig(SubmissionConfigs.NAME, channel.name);
            this.config.setConfig(SubmissionConfigs.SUBMISSION_THREAD_ID, channel.id);
            this.config.setConfig(SubmissionConfigs.SUBMISSION_THREAD_URL, channel.url);
        }
        this.config.setConfig(SubmissionConfigs.STATUS, SubmissionConfigs.STATUS.default);

        if (conversation) {
            this.config.setConfig(SubmissionConfigs.CONVERSATION, conversation.source);
            await this.save();
        }
        await this.checkStatusMessage();
        if (conversation) {
            await this.extraction.postFirstDraft(conversation.records);
            await this.save();
        } else {
            this.checkLLMExtraction();
        }
        await runStartHooks(this);
    }

    public async getSubmissionChannel(dontUnarchive: boolean = false, reportDeleted = false): Promise<TextThreadChannel | null> {
        const channel = await this.guildHolder.getGuild().channels.fetch(this.id).catch(error => {
            if (reportDeleted && error?.code === RESTJSONErrorCodes.UnknownChannel) throw error;
            return null;
        });
        if (!channel) {
            return null;
        }

        // check if archived
        if (!dontUnarchive && channel.isThread() && channel.archived) {
            await channel.setArchived(false);
        }

        return channel as TextThreadChannel;
    }

    /** A message posted in the thread: starts the AI's extraction if it has not run yet. */
    public async handleMessage(message: Message): Promise<boolean> {
        this.checkLLMExtraction();
        await runMessageHooks(this, message);
        return false;
    }

    // --- Status and panel (SubmissionFlow, SubmissionPanel, SubmissionNotifications) --------------------------------

    public checkStatusMessage(): Promise<void> {
        return checkStatusMessage(this);
    }

    public isPublishable(withoutEndorsers: boolean = false): boolean {
        return isPublishable(this, withoutEndorsers);
    }

    public areEndorsersRequired(): boolean {
        return areEndorsersRequired(this);
    }

    public getRequiredEndorsementsCount(): number {
        return getRequiredEndorsementsCount(this);
    }

    public statusUpdated(options?: { holdChanged?: boolean }): Promise<void> {
        return statusUpdated(this, options);
    }

    public updateTags(): Promise<void> {
        return updateTags(this);
    }

    public sendNotificationsToSubscribers(channel: TextThreadChannel): Promise<void> {
        return sendNotificationsToSubscribers(this, channel);
    }

    setLock(locked: boolean, reason: string = '') {
        this.config.setConfig(SubmissionConfigs.IS_LOCKED, locked);
        this.config.setConfig(SubmissionConfigs.LOCK_REASON, reason);
    }

    // --- The AI's first draft (SubmissionExtraction) ----------------------------------------------------------------

    public checkLLMExtraction(): Promise<void> {
        return this.extraction.checkLLMExtraction();
    }

    public forceLLMExtraction(): Promise<void> {
        return this.extraction.forceLLMExtraction();
    }

    public checkReview(): Promise<void> {
        return this.extraction.checkReview();
    }

    // --- Files (SubmissionMedia) ------------------------------------------------------------------------------------

    /** Whether the chosen images are being downloaded and processed. */
    public get imagesProcessing(): boolean {
        return this.media.imagesProcessing;
    }

    /** Whether the chosen attachments are being downloaded and analyzed. */
    public get attachmentsProcessing(): boolean {
        return this.media.attachmentsProcessing;
    }

    public processImages(proposed?: Image[]): Promise<Image[]> {
        return this.media.processImages(proposed);
    }

    public processAttachments(proposed?: Attachment[], onOptimize?: () => Promise<void>): Promise<Attachment[]> {
        return this.media.processAttachments(proposed, onOptimize);
    }

    public editFileInfo(images: boolean, original: BaseAttachment, edited: BaseAttachment, position: number): Promise<void> {
        return this.media.editFileInfo(images, original, edited, position);
    }

    public shouldOptimizeAttachments(): boolean {
        return this.media.shouldOptimizeAttachments();
    }

    public optimizeAttachments(progressCallback?: (message: string) => Promise<void>): Promise<void> {
        return this.media.optimizeAttachments(progressCallback);
    }

    public getProcessedImagesFolder(): string {
        return safeJoinPath(this.folderPath, 'processed_images');
    }

    public getAttachmentFolder(): string {
        return safeJoinPath(this.folderPath, 'attachments');
    }

    public getTempFolder(): string {
        return safeJoinPath(this.folderPath, 'temp');
    }

    async getAttachments(): Promise<BaseAttachment[]> {
        return this.media.getAttachments();
    }

    public withReviewedMedia(files: ReviewedMedia, save: (ready: ReviewedMedia) => Promise<void>) {
        return this.media.withReviewedMedia(files, save);
    }

    /**
     * Finds an attachment listed in this submission. Only attachments the submission lists are returned;
     * other files posted in the thread are never served.
     */
    async getAttachmentById(attachmentId: string): Promise<Attachment | null> {
        return this.media.getAttachmentById(attachmentId);
    }

    public clearAttachmentsCache() {
        this.media.clearAttachmentsCache();
    }

    // --- Authors and draft (SubmissionAuthors) ------------------------------------------------------------------

    public getPotentialAuthorsFromMessageContent(): Promise<DiscordAuthor[]> {
        return this.authors.getPotentialAuthorsFromMessageContent();
    }

    public onAuthorsUpdated(): Promise<void> {
        return this.authors.onAuthorsUpdated();
    }

    public handleThreadUpdate(oldThread: AnyThreadChannel, newThread: AnyThreadChannel): Promise<void> {
        return this.authors.handleThreadUpdate(oldThread, newThread);
    }

    public recordRename(old: string, name: string, by: Snowflake): Promise<void> {
        return this.authors.rename(old, name, by);
    }

    public refreshDraft(): Promise<void> {
        return this.authors.refreshDraft();
    }

    // --- Publishing (SubmissionPublishing) --------------------------------------------------------------------------

    public publish(silent: boolean = false, force: boolean = false, reprocessImages: boolean = false, details?: PublishCommitMessage,
        statusCallback?: (status: string) => Promise<void>, session?: SessionDecision) {
        return withJob(this.guildHolder, { kind: "Publication", channel: this.id, atomic: true },
            job => job.commit(() => this.publishing.publish(silent, force, reprocessImages, details, statusCallback, session)));
    }

    public retract(): Promise<void> {
        return withJob(this.guildHolder, { kind: "Retraction", channel: this.id, atomic: true },
            job => job.commit(() => this.publishing.retract()));
    }

    // --- Storage, cache and work queue ------------------------------------------------------------------------------

    public updateLastAccessed() {
        this.lastAccessed = Date.now();
    }

    public async load() {
        await this.config.loadConfig();
        await this.revisions.load();
        this.savedSelection = this.testSelection();
    }

    public get publishingInProgress(): boolean { return this.publishing.inProgress; }

    public isDiscarded(): boolean {
        return this.discarded;
    }

    private savedSelection?: string;
    private testSelection() {
        if (!this.config.getConfig(SubmissionConfigs.CREA_RECORD)) return;
        return JSON.stringify((this.config.getConfig(SubmissionConfigs.ATTACHMENTS) ?? [])
            .map(file => [file?.id, file?.hash, file?.name]).sort());
    }

    private recheckTestFiles(selection: string | undefined) {
        if (this.discarded) return;
        const previous = this.savedSelection;
        this.savedSelection = selection;
        if (previous === undefined || selection === undefined || previous === selection) return;
        // The service can see the committed selection now. Don't wait on
        // network IO or re-enter the submission queue from this save.
        void import("../crea/CreaRecord.js").then(({ refreshCreaRecord }) =>
            refreshCreaRecord(this.guildHolder, this.id, true)
        ).catch(() => console.warn(`Could not recheck Crea files for submission ${this.id}.`));
    }

    public async save(requireSuccess = false) {
        if (requireSuccess) {
            if (this.discarded) throw new Error("This submission was removed.");
            return this.config.saveConfigOrThrow();
        }
        if (this.discarded) return; // Its thread was deleted: never write it back.
        await this.config.saveConfig();
    }

    /** Work on this submission, one piece at a time (see run). */
    private readonly work = new WorkQueue();
    /** Set when the submission's thread was deleted, so it is never saved again. */
    private discarded = false;

    /**
     * Runs one piece of work on this submission (an interaction, a thread message) after earlier work on it has
     * finished, so two people's edits do not interleave. It waits at most maxWaitMs for earlier work: an interaction
     * must be answered within 3 s, so after that it runs alongside, as before. Work in flight keeps the submission
     * in the cache. Not reentrant: call it only where work enters (dispatch), never from inside a piece of work.
     */
    public run<T>(work: () => Promise<T>, maxWaitMs: number = Infinity): Promise<T> {
        return this.work.run(work, maxWaitMs);
    }

    /** Marks the submission as gone (its thread was deleted): later saves do nothing. */
    public discard(): void {
        this.discarded = true;
    }

    /** Whether it can be dropped from the cache: nothing in progress (canDiscard) and nothing unsaved. */
    public canJunk(): boolean {
        if (this.config.needsSave()) {
            return false; // Unsaved changes: the loop saves it first.
        }
        return this.canDiscard();
    }

    /** Whether nothing is in progress on it (work, AI responses), so it may be dropped or deleted. */
    public canDiscard(): boolean {
        if (this.work.inFlight > 0 || this.config.isSaving || this.revisions.isUpdating || this.publishing.inProgress) {
            return false; // Work on it is in progress: dropping it now would lose that work's changes.
        }
        if (this.extraction.isInProgress()) {
            return false; // Cannot junk while LLM response is in progress
        }

        if (this.media.imagesProcessing) {
            return false; // Cannot junk while images are being processed
        }

        if (this.media.attachmentsProcessing) {
            return false; // Cannot junk while attachments are being processed
        }

        if (this.authors.tagging) {
            return false;
        }

        return true;
    }

    public getId(): Snowflake {
        return this.id;
    }

    public getConfigManager(): ConfigManager {
        return this.config;
    }

    public getRevisionsManager(): RevisionManager {
        return this.revisions;
    }

    public getFolderPath(): string {
        return this.folderPath;
    }

    public getGuildHolder(): GuildHolder {
        return this.guildHolder;
    }
}
