import { TemporaryCache } from "../archive/TemporaryCache.js";
import { optimizeAttachments, processAttachments } from "../utils/attachments/AttachmentFiles.js";
import { getAllAttachments } from "../utils/attachments/AttachmentSources.js";
import { processImages } from "../utils/attachments/Images.js";
import { safeJoinPath } from "../utils/SafePath.js";
import type { Attachment, BaseAttachment } from "./Attachment.js";
import type { Submission } from "./Submission.js";
import { SubmissionConfigs } from "./SubmissionConfigs.js";
import { draftAltText } from "../health/AltText.js";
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
            const channel = await submission.getSubmissionChannel();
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

    public async processImages() {
        if (this.imagesProcessing) {
            console.error('Images are already being processed');
            return;
        }
        this.imagesProcessing = true;
        try {
            const config = this.submission.getConfigManager();
            const images = config.getConfig(SubmissionConfigs.IMAGES) || [];
            const processedFolder = this.submission.getProcessedImagesFolder();
            const downloadFolder = safeJoinPath(this.submission.getFolderPath(), 'downloaded_images');
            await processImages(images, downloadFolder, processedFolder, this.submission.getGuildHolder().getBot());
            config.setConfig(SubmissionConfigs.IMAGES, images);
            this.imagesProcessing = false;
            draftAltText(this.submission).catch(error => console.error("Could not draft image descriptions:", error));
        } catch (error: any) {
            this.imagesProcessing = false;
            console.error('Error processing images:', error.message);
            throw error;
        }
    }

    public async processAttachments() {
        if (this.attachmentsProcessing) {
            console.error('Attachments are already being processed');
            return;
        }
        this.attachmentsProcessing = true;
        try {
            const config = this.submission.getConfigManager();
            const attachments = config.getConfig(SubmissionConfigs.ATTACHMENTS) || [];
            const attachmentsFolder = this.submission.getAttachmentFolder();
            await processAttachments(attachments, attachmentsFolder, this.submission.getGuildHolder().getBot());
            config.setConfig(SubmissionConfigs.ATTACHMENTS, attachments);
            this.attachmentsProcessing = false;
        } catch (error: any) {
            this.attachmentsProcessing = false;
            console.error('Error processing attachments:', error.message);
            throw error;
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
