import { createHash } from 'crypto'
import fs from 'fs/promises'
import type { Bot } from '../../Bot.js'
import type { Attachment, BaseAttachment } from '../../submissions/Attachment.js'
import { safeJoinPath } from '../SafePath.js'
import { formatSize } from '../StringUtils.js'
import { optimizeWorldsInZip } from '../WDLUtils.js'
import { analyzeAttachments, checkedUploadName } from './AttachmentAnalysis.js'
import { downloadToFile, DownloadTooLargeError, refreshAttachments } from './Download.js'
import { getFileKey, sessionFileName } from './FileNames.js'
import { canOptimizeWorld, isAttachmentZip } from './AttachmentKinds.js'

/** A submission's attachment files: downloading and analyzing them, renaming them, and optimizing world downloads. */

/** A modal upload is re-posted by our webhook. Identify a ZIP before Discord assigns the copy's name.
 * Reuse the downloaded bytes for normal processing, and remove the temporary file on any failure. */
export async function relayUpload(file: Attachment, folder: string,
    send: (name: string, source: string) => Promise<{ id: string; url: string } | undefined>): Promise<void> {
    const zip = isAttachmentZip(file);
    let temp: string | undefined;
    try {
        let source = file.url;
        if (zip) {
            await fs.mkdir(folder, { recursive: true });
            temp = await fs.mkdtemp(safeJoinPath(folder, "relay-"));
            source = safeJoinPath(temp, "input.zip");
            file.hash = await downloadToFile(file.url, source, file.size, {
                followRedirect: false, retry: { limit: 0 }, signal: AbortSignal.timeout(120_000),
            });
            file.name = await checkedUploadName(file.name, source);
        }
        const copy = await send(file.name, source);
        if (copy) {
            file.id = copy.id;
            file.url = copy.url;
        }
        if (zip) {
            const key = getFileKey(file);
            await fs.rename(source, safeJoinPath(folder, key));
            file.path = key;
        }
    } finally {
        if (temp) await fs.rm(temp, { recursive: true, force: true });
    }
}

export async function changeAttachmentName(attachments_folder: string, oldAttachment: BaseAttachment, newAttachment: BaseAttachment): Promise<void> {
    if (!newAttachment.canDownload || !newAttachment.path) {
        return;
    }
    const oldPath = safeJoinPath(attachments_folder, oldAttachment.path || getFileKey(oldAttachment));
    const newPath = safeJoinPath(attachments_folder, getFileKey(newAttachment));

    try {
        await fs.rename(oldPath, newPath);
        newAttachment.path = getFileKey(newAttachment);
    } catch (error) {
        newAttachment.name = oldAttachment.name;
        throw error;
    }
}

export async function processAttachments(attachments: Attachment[], attachments_folder: string, bot: Bot, remove_old: boolean = true): Promise<Attachment[]> {
    // Check if the folder exists, if not, create it
    if (attachments.length > 0) {
        if (!await fs.access(attachments_folder).then(() => true).catch(() => false)) {
            await fs.mkdir(attachments_folder, { recursive: true });
        }
    }

    // Discord still reports the original .zip on a later fetch. Reuse the identified file with this same upload id.
    for (const attachment of attachments) {
        if (!attachment.canDownload || attachment.path || !isAttachmentZip(attachment)) continue;
        const normalized = getFileKey({ ...attachment, name: sessionFileName(attachment.name) });
        if (normalized !== getFileKey(attachment) && await fs.access(safeJoinPath(attachments_folder, normalized)).then(() => true, () => false)) {
            attachment.path = normalized;
        }
    }
    // Remove attachments that are already processed but not in the current list
    if (remove_old) {
        const existingFiles = await fs.readdir(attachments_folder);
        await Promise.all(existingFiles.map(async file => {
            // check if the file is in the attachments list
            const fileKey = file.toLowerCase();
            if (!attachments.some(attachment => getFileKey(attachment) === fileKey || attachment.path?.toLowerCase() === fileKey)) {
                const filePath = safeJoinPath(attachments_folder, file);
                try {
                    await fs.unlink(filePath);
                } catch (err) {
                    console.error(`Failed to remove file ${filePath}:`, err);
                }
            }
        }));
    }

    const attachmentURLs = attachments.map(a => a.url);
    const attachmentURLsRefreshed = await refreshAttachments(attachmentURLs, bot);

    // Process each attachment
    await Promise.all(attachments.map(async (attachment, index) => {
        const key = getFileKey(attachment);
        if (attachment.canDownload && !attachment.path) {
            const attachmentPath = safeJoinPath(attachments_folder, key);

            // If the attachment already exists, skip download
            if (!await fs.access(attachmentPath).then(() => true).catch(() => false)) {
                try {
                    attachment.hash = await downloadToFile(attachmentURLsRefreshed[index], attachmentPath);
                } catch (error) {
                    if (error instanceof DownloadTooLargeError) {
                        throw new Error(`Attachment ${attachment.name} is larger than the ${formatSize(error.maxBytes)} download limit.`);
                    }
                    throw new Error(`Failed to download attachment ${attachment.name} at ${attachmentURLsRefreshed[index]}, try reuploading the file directly to the thread.`);
                }
            }
            // A cached file (for example when the picker is opened a second time) also needs analysis.
            attachment.path = key;
        }
    }));

    // Analyze attachments
    await analyzeAttachments(attachments, attachments_folder);

    return attachments;
}

export async function optimizeAttachments(
    attachments: Attachment[],
    attachments_folder: string, temp_folder: string,
    progressCallback: (message: string) => Promise<void>
): Promise<Attachment[]> {
    let tempIndex = 0;
    await fs.mkdir(temp_folder, { recursive: true });

    const optimized_folder = safeJoinPath(temp_folder, 'optimized');
    await fs.mkdir(optimized_folder, { recursive: true });

    for (const attachment of attachments) {
        if (attachment.wdl && attachment.path && canOptimizeWorld(attachment)) {
            const attachmentPath = safeJoinPath(attachments_folder, attachment.path);
            const optimizedPath = safeJoinPath(optimized_folder, attachment.path);

            const existsInOptimized = await fs.access(optimizedPath).then(() => true).catch(() => false);
            if (existsInOptimized) { // do nothing if already optimized
                continue;
            }

            const existsInOriginal = await fs.access(attachmentPath).then(() => true).catch(() => false);
            if (!existsInOriginal) {
                continue;
            }

            const originalFileStats = await fs.stat(attachmentPath).catch(() => null);

            await progressCallback(`Optimizing attachment ${attachment.name}...`);
            // make temp folder

            const tempAttachmentPath = safeJoinPath(temp_folder, `temp_${tempIndex++}`);

            await fs.mkdir(tempAttachmentPath);
            try {
                const result = await optimizeWorldsInZip(attachmentPath, tempAttachmentPath, optimizedPath);
                if (result.zipPath) {
                    attachment.wdl.optimized = true;

                    // update size
                    const optimizedFileStats = await fs.stat(result.zipPath).catch(() => null);
                    if (optimizedFileStats) {
                        attachment.unoptimizedSize = originalFileStats?.size;
                        attachment.size = optimizedFileStats.size;
                    }

                    // overwrite attachment path to optimized file
                    await fs.copyFile(result.zipPath, attachmentPath);
                }
            } catch (error) {
                console.error('Error optimizing WDL file:', error);
            }

            const finalFileData = await fs.readFile(attachmentPath).catch(() => null);
            if (finalFileData) {
                attachment.hash = createHash('sha256').update(finalFileData).digest('hex');
            }
        }
    }

    // Remove temp folder
    await fs.rm(temp_folder, { recursive: true, force: true }).catch(() => { });

    return attachments;
}
