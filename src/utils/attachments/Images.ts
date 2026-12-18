import { createHash } from 'crypto'
import fs from 'fs/promises'
import sharp from 'sharp'
import type { Bot } from '../../Bot.js'
import type { BaseAttachment } from '../../submissions/Attachment.js'
import type { Image } from '../../submissions/Image.js'
import { safeJoinPath } from '../SafePath.js'
import { formatSize } from '../StringUtils.js'
import { downloadToFile, DownloadTooLargeError, refreshAttachments } from './Download.js'
import { getFileKey } from './FileNames.js'

/** Submission images: downloading and optimizing them, renaming their files, and sizing them for Discord posts. */

export async function changeImageName(processed_folder: string, oldImage: BaseAttachment, newImage: BaseAttachment): Promise<void> {

    const oldPath = safeJoinPath(processed_folder, getFileKey(oldImage, 'png'));
    const newPath = safeJoinPath(processed_folder, getFileKey(newImage, 'png'));
    try {
        await fs.rename(oldPath, newPath);
        newImage.path = getFileKey(newImage, 'png');
    } catch (error) {
        console.error(`Failed to rename image file from ${oldPath} to ${newPath}:`, error);
    }
}

export async function optimizeImage(path: string, processedPath: string): Promise<{
    width: number;
    height: number;
    size: number;
}> {
    let simage = sharp(path);
    const stats = await simage.stats();
    if (!stats.isOpaque) {
        simage = simage.trim();
    }

    const s = await simage
        .resize({
            width: 1200,
            height: 1200,
            fit: 'inside',
            withoutEnlargement: true,
        })
        .png({
            compressionLevel: 9,
            palette: true,
            effort: 8
        })
        .toFile(processedPath);
    return {
        width: s.width,
        height: s.height,
        size: s.size,
    };
}

export async function processImages(images: Image[], download_folder: string, processed_folder: string, bot: Bot): Promise<Image[]> {
    if (images.length > 0) {
        // Check if the folders exist, if not, create them
        if (!await fs.access(download_folder).then(() => true).catch(() => false)) {
            await fs.mkdir(download_folder, { recursive: true });
        }
        if (!await fs.access(processed_folder).then(() => true).catch(() => false)) {
            await fs.mkdir(processed_folder, { recursive: true });
        }
    }

    // Remove images that are already processed but not in the current list
    const existingFiles = await fs.readdir(processed_folder);
    await Promise.all(existingFiles.map(async file => {
        // check if the file is in the images list
        const fileKey = file.toLowerCase();
        if (!images.some(image => getFileKey(image, 'png') === fileKey)) {
            const filePath = safeJoinPath(processed_folder, file);
            try {
                await fs.unlink(filePath);
            } catch (err) {
                console.error(`Failed to remove file ${filePath}:`, err);
            }
        }
    }));

    const imageURLs = images.map(image => image.url);
    const refreshedURLs = await refreshAttachments(imageURLs, bot);

    await Promise.all(images.map(async (image, i) => {
        const processedKey = getFileKey(image, 'png');
        const processedPath = safeJoinPath(processed_folder, processedKey);
        // If the processed image already exists, skip processing
        if (await fs.access(processedPath).then(() => true).catch(() => false)) {
            // set path though
            image.path = processedKey;
            return;
        }

        const downloadPath = safeJoinPath(download_folder, getFileKey(image));
        try {
            await downloadToFile(refreshedURLs[i], downloadPath);
        } catch (error) {
            if (error instanceof DownloadTooLargeError) {
                throw new Error(`Image ${image.name} is larger than the ${formatSize(error.maxBytes)} download limit.`);
            }
            throw new Error(`Failed to download image ${image.name} at ${refreshedURLs[i]}, try reuploading the file directly to the thread.`);
        }
        const metadata = await optimizeImage(downloadPath, processedPath);
        image.width = metadata.width;
        image.height = metadata.height;
        image.size = metadata.size;
        image.path = processedKey;
        const optimizedData = await fs.readFile(processedPath);
        image.hash = createHash('sha256').update(optimizedData).digest('hex');


        await fs.unlink(downloadPath); // Remove the original file after processing
    }));

    // Remove the download folder if it was created
    try {
        await fs.rm(download_folder, { recursive: true, force: true });
    } catch (err) {

    }

    return images;

}

export async function processImageForDiscord(file_path: string, temp_dir: string, num_images: number, image_idx: number, isGalleryView: boolean): Promise<string> {
    const output_path = safeJoinPath(temp_dir, `processed_${image_idx}.png`);
    let newWidth = 386 * 2;
    let newHeight = 258 * 2;
    let padding = 0;

    if (isGalleryView) {
        if (num_images === 1) { // Single image, use larger size
            padding = 60;
            newHeight = newHeight - padding;
        } else if (num_images === 2) { // Two images, width is half
            newWidth = Math.floor(newWidth / 2) - 15;
            padding = 60;
            newHeight = newHeight - padding;
        } else if (num_images === 3) { // Three images
            if (image_idx === 0) { // First image is large
                newWidth = Math.floor(newWidth / 2) - 15;
                newHeight = newHeight;
            } else { // Other two images are small
                newWidth = Math.floor(newWidth / 2) - 15;
                newHeight = Math.floor(newHeight / 2) - 10;
            }
            padding = 0;
        } else { // More than or equal to four images, all are tiny
            if (image_idx > 3) {
                newWidth = 546; // discord quad image size
                newHeight = 346;
            }
            padding = 0;
        }
    } else { // not gallery view, use 1:1 aspect ratio for first image
        if (image_idx === 0 || num_images < 4) {
            newWidth = 800;
            newHeight = 800;
        } else {
            newWidth = 546; // discord quad image size
            newHeight = 346;
        }
    }

    // Scale so that largest dimension is 1200px
    if (newWidth > newHeight) {
        const scale = 1200 / newWidth;
        newWidth = 1200;
        newHeight = Math.floor(newHeight * scale);
        // also scale padding
        padding = Math.floor(padding * scale);
    } else {
        const scale = 1200 / newHeight;
        newHeight = 1200;
        newWidth = Math.floor(newWidth * scale);
        // also scale padding
        padding = Math.floor(padding * scale);
    }

    await sharp(file_path)
        .resize({
            width: newWidth,
            height: newHeight,
            fit: 'contain',
            // withoutEnlargement: true,
            background: { r: 0, g: 0, b: 0, alpha: 0 }
        })
        .extend({
            bottom: padding,
            background: { r: 0, g: 0, b: 0, alpha: 0 }
        })
        .png({
            compressionLevel: 9,
            palette: true,
        })
        .toFile(output_path);

    return output_path;
}
