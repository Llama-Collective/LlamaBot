import { TemporaryCache } from "../archive/TemporaryCache.js";
import fs from "node:fs/promises";
import { optimizeAttachments, processAttachments } from "../utils/attachments/AttachmentFiles.js";
import { getAllAttachments } from "../utils/attachments/AttachmentSources.js";
import { processImages } from "../utils/attachments/Images.js";
import { managedDirectory, managedFile, mediaPath, privateDirectory, removePrivateDirectory, safeJoinPath } from "../utils/SafePath.js";
import { selectionLimit, type Attachment, type BaseAttachment } from "./Attachment.js";
import type { Image } from "./Image.js";
import type { Config } from "../config/ConfigManager.js";
import { pruneMedia, stageRename } from "../utils/attachments/MediaFiles.js";
import type { Submission } from "./Submission.js";
import { SubmissionConfigs } from "./SubmissionConfigs.js";
import { getDiscordAuthorsFromIDs } from "../utils/AuthorLookup.js";
import { AuthorType, type Author } from "./Author.js";
import { canOptimizeWorld } from "../utils/attachments/AttachmentKinds.js";
import { uniqueFileName } from "../utils/attachments/FileNames.js";

export type ReviewedMedia = { images?: Image[]; attachments?: Attachment[] };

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
        key: Config<T[] | null>, proposed: T[] | undefined,
        prepare: (files: T[], previous: T[] | null) => Promise<void | ((saved: boolean) => Promise<void>)>,
    ): Promise<T[]> {
        const images = key === SubmissionConfigs.IMAGES;
        const busy = images ? "imagesProcessing" : "attachmentsProcessing";
        if (this[busy]) throw new Error(`${images ? "Images" : "Attachments"} are already being processed.`);
        if (this.submission.publishingInProgress) throw new Error("Wait for publication to finish before changing files.");
        const config = this.submission.getConfigManager();
        const previous = config.getConfig(key);
        if (proposed === undefined && previous === null) return [];
        if (proposed && proposed.length > selectionLimit(images)) {
            throw new Error(images ? "Select at most five images." : "Select at most ten files.");
        }
        if (proposed && new Set(proposed.map(file => file.id)).size !== proposed.length) {
            throw new Error("That file is already selected.");
        }
        const wasSet = config.isConfigSet(key);
        this[busy] = true;
        try {
            const files = structuredClone(proposed ?? previous ?? []);
            const cleanup = await prepare(files, previous);
            let saved = false;
            try {
                if (config.getConfig(key) !== previous) throw new Error("The selection changed. Open the picker again.");
                config.setConfig(key, files);
                await this.submission.save(true);
                saved = true;
            } catch (error) {
                if (config.getConfig(key) === files) {
                    if (wasSet) config.setConfig(key, previous);
                    else config.deleteConfig(key);
                }
                throw error;
            } finally {
                // Only retire the previous files once submission.json has been replaced.
                if (cleanup) await cleanup(saved).catch(error => console.warn("Could not clean up unused media:", error));
            }
            return files;
        } finally {
            this[busy] = false;
        }
    }

    public async processImages(proposed?: Image[]): Promise<Image[]> {
        return this.select(SubmissionConfigs.IMAGES, proposed, async images => {
            const folder = this.submission.getProcessedImagesFolder();
            const downloads = safeJoinPath(this.submission.getFolderPath(), "downloaded_images");
            await processImages(images, downloads, folder, this.submission.getGuildHolder().getBot(), false);
            return async saved => { if (saved) await pruneMedia(folder, images); };
        });
    }

    public async processAttachments(proposed?: Attachment[], onOptimize?: () => Promise<void>): Promise<Attachment[]> {
        return this.select(SubmissionConfigs.ATTACHMENTS, proposed, async (files, previous) => {
            const folder = this.submission.getAttachmentFolder();
            const retained = new Set(previous?.flatMap(file => file.path ? [file.path] : []));
            await processAttachments(files, folder, this.submission.getGuildHolder().getBot(), false, retained);
            if (proposed && files.some(canOptimizeWorld)) {
                await onOptimize?.();
                await optimizeAttachments(files, folder, this.submission.getTempFolder(), async () => {});
            }
            return async saved => { if (saved) await pruneMedia(folder, files); };
        });
    }

    /** Multi-field reviews have a single save. Process only new uploads in scratch space,
     * then install them without ever overwriting a file selected by the current draft. */
    public async withReviewedMedia(proposed: ReviewedMedia, save: (ready: ReviewedMedia) => Promise<void>) {
        if (!proposed.images && !proposed.attachments) return save({});
        if (this.imagesProcessing || this.attachmentsProcessing || this.submission.publishingInProgress)
            throw new Error("Files or publication are already in progress.");
        this.imagesProcessing = this.attachmentsProcessing = true;
        const config = this.submission.getConfigManager();
        const ready = structuredClone(proposed);
        const bot = this.submission.getGuildHolder().getBot();
        const installed: string[] = [];
        const retired: string[] = [];
        let scratch: string | undefined;
        let saved = false;
        try {
            for (const list of ["attachments", "images"] as const) {
                const images = list === "images";
                const files = ready[list];
                if (!files) continue;
                if (files.length > selectionLimit(images) || new Set(files.map(file => file.id)).size !== files.length)
                    throw new Error("Invalid upload selection.");
                const previous = config.getConfig(images ? SubmissionConfigs.IMAGES : SubmissionConfigs.ATTACHMENTS) ?? [];
                const folder = images ? this.submission.getProcessedImagesFolder() : this.submission.getAttachmentFolder();
                await managedDirectory(folder);
                for (const file of files) {
                    const prior = previous.find(old => old.id === file.id);
                    if (prior && prior.canDownload && prior.name !== file.name) {
                        const staged = await stageRename(folder, prior, file, images);
                        if (staged && file.path) installed.push(mediaPath(folder, file.path));
                    }
                }
                const added = files.filter(file => !previous.some(was => was.id === file.id));
                if (added.length) {
                    scratch ??= await privateDirectory(this.submission.getTempFolder(), "review-");
                    const staging = safeJoinPath(scratch, list);
                    if (images) await processImages(added, scratch, staging, bot, false);
                    else {
                        await processAttachments(added, staging, bot, false);
                        if (added.some(canOptimizeWorld)) await optimizeAttachments(added, staging, scratch, async () => {});
                    }
                    const used = new Set((await fs.readdir(folder)).map(name => name.toLowerCase()));
                    for (const file of added) {
                        if (!file.path) throw new Error("The upload could not be processed.");
                        const from = mediaPath(staging, file.path);
                        if (!await managedFile(from)) throw new Error("A processed upload is missing.");
                        file.path = uniqueFileName(file.path, used);
                        used.add(file.path.toLowerCase());
                        const to = mediaPath(folder, file.path);
                        await fs.rename(from, to);
                        installed.push(to);
                    }
                }
                const keep = new Set(files.map(file => file.path?.toLowerCase()));
                for (const old of previous) {
                    if (old.path && !keep.has(old.path.toLowerCase())) retired.push(mediaPath(folder, old.path));
                }
            }
            await save(ready);
            saved = true;
        } finally {
            for (const file of saved ? retired : installed) {
                await fs.unlink(file).catch(error => {
                    if (error.code !== "ENOENT") console.warn("An unused submission file could not be removed.");
                });
            }
            if (scratch) await removePrivateDirectory(scratch).catch(() => console.warn("Could not remove review workspace."));
            this.imagesProcessing = this.attachmentsProcessing = false;
            if (saved) this.clearAttachmentsCache();
        }
    }

    /** A details form edits one saved item. Avoid re-downloading or re-analyzing the entire selection. */
    public async editFileInfo(images: boolean, original: BaseAttachment, edited: BaseAttachment, position: number) {
        const key = images ? SubmissionConfigs.IMAGES : SubmissionConfigs.ATTACHMENTS;
        await this.select(key, undefined, async (files, previous) => {
            const index = previous?.indexOf(original) ?? -1;
            if (index === -1) throw new Error("The selection changed. Open the picker again.");
            const [file] = files.splice(index, 1);
            files.splice(position, 0, file);
            file.name = edited.name;
            file.description = edited.description;
            if (file.name === original.name || !file.canDownload) return;
            const folder = images ? this.submission.getProcessedImagesFolder() : this.submission.getAttachmentFolder();
            return stageRename(folder, original, file, images);
        });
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
