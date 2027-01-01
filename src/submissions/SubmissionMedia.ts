import { TemporaryCache } from "../archive/TemporaryCache.js";
import { optimizeAttachments, processAttachments } from "../utils/attachments/AttachmentFiles.js";
import { getAllAttachments } from "../utils/attachments/AttachmentSources.js";
import { processImages } from "../utils/attachments/Images.js";
import { safeJoinPath } from "../utils/SafePath.js";
import type { Attachment, BaseAttachment } from "./Attachment.js";
import type { Image } from "./Image.js";
import type { Config } from "../config/ConfigManager.js";
import { pruneMedia } from "../utils/attachments/MediaFiles.js";
import type { Submission } from "./Submission.js";
import { SubmissionConfigs } from "./SubmissionConfigs.js";
import { getDiscordAuthorsFromIDs } from "../utils/AuthorLookup.js";
import { AuthorType, type Author } from "./Author.js";
import { canOptimizeWorld } from "../utils/attachments/AttachmentKinds.js";

/**
 * A submission's files: the attachments found in its thread (cached for five minutes), and the images and
 * attachments chosen for it, downloaded, analyzed and optimized into its folder. One of each kind of processing at a time.
 */
export class SubmissionMedia {
    public imagesProcessing: boolean = false;
    public attachmentsProcessing: boolean = false;
    private cachedAttachments: TemporaryCache<BaseAttachment[]>;

    constructor(private readonly submission: Submission) {
        this.cachedAttachments = new TemporaryCache<BaseAttachment[]>(5 * 60 * 1000, async () => {
            const channel = await submission.getSubmissionChannel(true);
            if (!channel) {
                throw new Error('Submission channel not found');
            }
            const holder = submission.getGuildHolder();
            const uploads = submission.getConfigManager().getConfig(SubmissionConfigs.CONVERSATION)?.uploads ?? [];
            const starterAuthors = new Map<string, Author>();
            if (uploads.length) {
                const authors = await getDiscordAuthorsFromIDs(holder, [...new Set(uploads.map(file => file.by))]);
                for (const { name, by } of uploads) {
                    const author = authors.find(candidate => candidate.id === by);
                    starterAuthors.set(name, author ?? { type: AuthorType.DiscordDeleted, id: by, username: "Unknown uploader" });
                }
            }
            return getAllAttachments(channel, holder.getBot().client.user?.id || '', starterAuthors);
        });
    }

    /** The autosave loop must only see finished selections. Process copies
     * because analysis mutates paths, filenames and other cached metadata. */
    private async select<T extends BaseAttachment>(
        key: Config<T[] | null>, proposed: T[] | undefined, folder: string, prepare: (files: T[], previous: T[] | null) => Promise<void>,
    ): Promise<T[]> {
        if (this.submission.publishingInProgress) throw new Error("Wait for publication to finish before changing files.");
        const config = this.submission.getConfigManager();
        const previous = config.getConfig(key);
        const wasSet = config.isConfigSet(key);
        const files = structuredClone(proposed ?? previous ?? []);
        await prepare(files, previous);
        if (config.getConfig(key) !== previous) throw new Error("The selection changed. Open the picker again.");
        config.setConfig(key, files);
        try {
            await this.submission.save(true);
        } catch (error) {
            if (config.getConfig(key) === files) {
                if (wasSet) config.setConfig(key, previous);
                else config.deleteConfig(key);
            }
            throw error;
        }
        // The old files must remain usable until submission.json has been replaced.
        await pruneMedia(folder, files).catch(error => console.warn("Could not clean up unused media:", error));
        return files;
    }

    public async processImages(proposed?: Image[]): Promise<Image[]> {
        if (this.imagesProcessing) throw new Error("Images are already being processed.");
        this.imagesProcessing = true;
        try {
            const folder = this.submission.getProcessedImagesFolder();
            const downloads = safeJoinPath(this.submission.getFolderPath(), "downloaded_images");
            return await this.select(SubmissionConfigs.IMAGES, proposed, folder, async images => {
                await processImages(images, downloads, folder, this.submission.getGuildHolder().getBot(), false);
            });
        } finally {
            this.imagesProcessing = false;
        }
    }

    public async processAttachments(proposed?: Attachment[], onOptimize?: () => Promise<void>): Promise<Attachment[]> {
        if (this.attachmentsProcessing) throw new Error("Attachments are already being processed.");
        this.attachmentsProcessing = true;
        try {
            const folder = this.submission.getAttachmentFolder();
            return await this.select(SubmissionConfigs.ATTACHMENTS, proposed, folder, async (files, previous) => {
                const retained = new Set(previous?.flatMap(file => file.path ? [file.path] : []));
                await processAttachments(files, folder, this.submission.getGuildHolder().getBot(), false, retained);
                if (proposed && files.some(canOptimizeWorld)) {
                    await onOptimize?.();
                    await optimizeAttachments(files, folder, this.submission.getTempFolder(), async () => {});
                }
            });
        } finally {
            this.attachmentsProcessing = false;
        }
    }

    public shouldOptimizeAttachments(): boolean {
        const attachments = this.submission.getConfigManager().getConfig(SubmissionConfigs.ATTACHMENTS) || [];
        return attachments.some(canOptimizeWorld);
    }

    public async optimizeAttachments(progressCallback?: (message: string) => Promise<void>) {
        try {
            const config = this.submission.getConfigManager();
            const attachments = config.getConfig(SubmissionConfigs.ATTACHMENTS) || [];
            const attachmentsFolder = this.submission.getAttachmentFolder();
            await optimizeAttachments(
                attachments, attachmentsFolder, this.submission.getTempFolder(),
                progressCallback || (async (_message: string) => { })
            );
            config.setConfig(SubmissionConfigs.ATTACHMENTS, attachments);
        } catch (error: any) {
            console.error('Error optimizing attachments:', error.message);
            throw error;
        }
    }

    /** Member uploads and attributed conversation starter files, cached for five minutes. */
    public getAttachments(): Promise<BaseAttachment[]> {
        return this.cachedAttachments.get();
    }

    public clearAttachmentsCache() {
        this.cachedAttachments.clear();
    }

    /**
     * Finds an attachment listed in this submission. Only attachments the submission lists are returned;
     * other files posted in the thread are never served.
     */
    public getAttachmentById(attachmentId: string): Attachment | null {
        const currentAttachments = this.submission.getConfigManager().getConfig(SubmissionConfigs.ATTACHMENTS) || [];
        return currentAttachments.find((att: Attachment) => att.id === attachmentId) || null;
    }
}
