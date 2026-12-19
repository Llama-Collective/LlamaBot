import { createHash } from 'crypto'
import fs from 'fs/promises'
import { createReadStream } from 'node:fs'
import { copyManagedFile } from '../AtomicFile.js'
import type { Bot } from '../../Bot.js'
import type { Attachment, BaseAttachment } from '../../submissions/Attachment.js'
import { managedDirectory, managedFile, mediaPath, privateDirectory, safeJoinPath } from '../SafePath.js'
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
            temp = await privateDirectory(folder, "relay-");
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
            const target = mediaPath(folder, key);
            await managedFile(target);
            await fs.rename(source, target);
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
    const oldPath = mediaPath(attachments_folder, oldAttachment.path || getFileKey(oldAttachment));
    const newPath = mediaPath(attachments_folder, getFileKey(newAttachment));

    try {
        await managedFile(oldPath);
        await managedFile(newPath);
        await fs.rename(oldPath, newPath);
        newAttachment.path = getFileKey(newAttachment);
    } catch (error) {
        newAttachment.name = oldAttachment.name;
        throw error;
    }
}

export async function processAttachments(attachments: Attachment[], attachments_folder: string, bot: Bot, remove_old: boolean = true): Promise<Attachment[]> {
    await managedDirectory(attachments_folder);
    for (const file of attachments) {
        if (file.path && file.canDownload) await managedFile(mediaPath(attachments_folder, file.path));
    }

    // Discord still reports the original .zip on a later fetch. Reuse the identified file with this same upload id.
    for (const attachment of attachments) {
        if (!attachment.canDownload || attachment.path || !isAttachmentZip(attachment)) continue;
        const normalized = getFileKey({ ...attachment, name: sessionFileName(attachment.name) });
        if (normalized !== getFileKey(attachment) && await managedFile(mediaPath(attachments_folder, normalized))) {
            attachment.path = normalized;
        }
    }
    // Remove attachments that are already processed but not in the current list
    if (remove_old) {
        const existingFiles = (await fs.readdir(attachments_folder, { withFileTypes: true }))
            .filter(item => item.isFile() && !item.name.startsWith('.')).map(item => item.name);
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
            const attachmentPath = mediaPath(attachments_folder, key);

            // If the attachment already exists, skip download
            if (!await managedFile(attachmentPath)) {
                try {
                    attachment.hash = await downloadToFile(attachmentURLsRefreshed[index], attachmentPath, attachment.size || undefined);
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
    for (const attachment of attachments) {
        if (!attachment.wdl || !attachment.path || !canOptimizeWorld(attachment)) continue;
        const attachmentPath = mediaPath(attachments_folder, attachment.path);
        const original = await managedFile(attachmentPath);
        if (!original) continue;
        await progressCallback(`Optimizing attachment ${attachment.name}...`);

        const scratch = await privateDirectory(temp_folder, 'optimize-');
        try {
            const result = await optimizeWorldsInZip(attachmentPath, scratch);
            const stats = await fs.stat(result.zipPath);
            const hash = createHash('sha256');
            for await (const chunk of createReadStream(result.zipPath)) hash.update(chunk);
            const current = await managedFile(attachmentPath);
            if (current?.ino !== original.ino || current.mtimeMs !== original.mtimeMs) continue;
            await copyManagedFile(result.zipPath, attachmentPath);
            attachment.hash = hash.digest('hex');
            attachment.wdl.optimized = true;
            attachment.unoptimizedSize = original.size;
            attachment.size = stats.size;
        } catch (error) {
            console.error('Error optimizing WDL file:', error);
        } finally {
            await fs.rm(scratch, { recursive: true, force: true });
        }
    }
    return attachments;
}
