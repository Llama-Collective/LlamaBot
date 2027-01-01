import fs from "fs/promises";
import { downloadToFile } from "../utils/attachments/Download.js";
import Path from "path";
import { optimizeImage } from "../utils/attachments/Images.js";
import { privateDirectory, removePrivateDirectory, safeJoinPath } from "../utils/SafePath.js";
import { inspectAttachmentZip, optimizeWorldsInZip, WorldMetadata, type ZipContents } from "../utils/WDLUtils.js";

/**
 * The /debug file tools: optimizing or analyzing a world download, and optimizing an image, given as an attachment.
 * Each works in its own folder under debug/ in the working directory, removed afterwards.
 */

/** Scratch names never incorporate Discord filenames or IDs. */
async function inDebugSession<T>(work: (session: string) => Promise<T>): Promise<T> {
    const session = await privateDirectory(safeJoinPath(process.cwd(), 'debug'), 'inspect-');
    try {
        return await work(session);
    } finally {
        await removePrivateDirectory(session).catch(() => null);
    }
}

async function download(url: string, filePath: string) {
    await downloadToFile(url, filePath, 128 * 1024 * 1024, { followRedirect: false });
}

/** A size as the optimize reply shows it: MB from 1 MB, else KB with one decimal; "Unknown" when not known. */
export function formatDebugSize(bytes: number | null | undefined): string {
    if (!bytes && bytes !== 0) {
        return 'Unknown';
    }
    const mb = bytes / (1024 * 1024);
    if (mb >= 1) {
        return `${mb.toFixed(2)} MB`;
    }
    return `${(bytes / 1024).toFixed(1)} KB`;
}

/** Optimizes the worlds in a zip with MCSelector. */
export async function optimizeWdlDownload(url: string, _attachmentId: string): Promise<{ outName: string; optimizedBuffer: Buffer; worlds: WorldMetadata[]; inputSize: number | undefined }> {
    return inDebugSession(async session => {
        const inputPath = safeJoinPath(session, 'input.zip');
        await download(url, inputPath);
        const inputStats = await fs.stat(inputPath).catch(() => null);
        if ((await inspectAttachmentZip(inputPath)).sessions.length) {
            throw new Error("This download contains a Crea session. World optimization would alter the saved session.");
        }

        const { zipPath, worlds } = await optimizeWorldsInZip(inputPath, session);
        if ((await fs.stat(zipPath)).size > 64 * 1024 * 1024) throw new Error("Optimized ZIP is too large for a debug reply");
        const optimizedBuffer = await fs.readFile(zipPath);
        const outName = Path.basename(zipPath);
        return { outName, optimizedBuffer, worlds, inputSize: inputStats?.size };
    });
}

/** The worlds and sessions a ZIP holds, read without changing anything. */
export async function analyzeZipDownload(url: string, _attachmentId: string): Promise<ZipContents> {
    return inDebugSession(async session => {
        const inputPath = safeJoinPath(session, 'input.zip');
        await download(url, inputPath);
        return inspectAttachmentZip(inputPath);
    });
}

/** Whether an attachment looks like an image, by content type or extension. */
export function isLikelyImage(name: string | null | undefined, contentType: string | null | undefined): boolean {
    const nameLower = (name || '').toLowerCase();
    return !!(contentType && contentType.startsWith('image/'))
        || nameLower.endsWith('.png')
        || nameLower.endsWith('.jpg')
        || nameLower.endsWith('.jpeg')
        || nameLower.endsWith('.webp')
        || nameLower.endsWith('.gif')
        || nameLower.endsWith('.bmp')
        || nameLower.endsWith('.tif')
        || nameLower.endsWith('.tiff');
}

/** Optimizes an image as archive images are (optimizeImage). */
export async function optimizeImageDownload(url: string, attachmentId: string, name: string | null | undefined): Promise<{ outputName: string; optimizedBuffer: Buffer; width: number; height: number; size: number }> {
    return inDebugSession(async session => {
        const safeName = Path.basename(name || `image-${attachmentId}`);
        const inputPath = safeJoinPath(session, "input");
        const outputName = `${Path.parse(safeName).name || 'image'}-optimized.png`;
        const outputPath = safeJoinPath(session, 'optimized.png');

        await download(url, inputPath);

        const metadata = await optimizeImage(inputPath, outputPath);
        const optimizedBuffer = await fs.readFile(outputPath);
        return { outputName, optimizedBuffer, width: metadata.width, height: metadata.height, size: metadata.size };
    });
}
