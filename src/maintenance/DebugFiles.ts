import fs from "fs/promises";
import got from "got";
import Path from "path";
import { optimizeImage } from "../utils/attachments/Images.js";
import { safeJoinPath } from "../utils/SafePath.js";
import { inspectAttachmentZip, optimizeWorldsInZip, WorldMetadata, type ZipContents } from "../utils/WDLUtils.js";

/**
 * The /debug file tools: optimizing or analyzing a world download, and optimizing an image, given as an attachment.
 * Each works in its own folder under debug/ in the working directory, removed afterwards.
 */

/** Runs work in a fresh session folder (debug/<time>-<attachment id>), removed afterwards whatever happens. */
async function inDebugSession<T>(attachmentId: string, work: (session: string) => Promise<T>): Promise<T> {
    const workRoot = process.cwd();
    const session = safeJoinPath(workRoot, 'debug', `${Date.now().toString(36)}-${attachmentId}`);
    try {
        await fs.mkdir(session, { recursive: true });
        return await work(session);
    } finally {
        await fs.rm(session, { recursive: true, force: true }).catch(() => null);
    }
}

async function download(url: string, filePath: string) {
    const res = await got(url, { responseType: 'buffer' });
    await fs.writeFile(filePath, res.body);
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
export async function optimizeWdlDownload(url: string, attachmentId: string): Promise<{ outName: string; optimizedBuffer: Buffer; worlds: WorldMetadata[]; inputSize: number | undefined }> {
    return inDebugSession(attachmentId, async session => {
        const inputPath = safeJoinPath(session, 'input.zip');
        await download(url, inputPath);
        const inputStats = await fs.stat(inputPath).catch(() => null);
        if ((await inspectAttachmentZip(inputPath)).sessions.length) {
            throw new Error("This download contains a Crea session. World optimization would alter the saved session.");
        }

        const outputTarget = safeJoinPath(session, 'optimized.zip');
        const { zipPath, worlds } = await optimizeWorldsInZip(inputPath, session, outputTarget);
        const optimizedBuffer = await fs.readFile(zipPath);
        const outName = Path.basename(zipPath);
        return { outName, optimizedBuffer, worlds, inputSize: inputStats?.size };
    });
}

/** The worlds and sessions a ZIP holds, read without changing anything. */
export async function analyzeZipDownload(url: string, attachmentId: string): Promise<ZipContents> {
    return inDebugSession(attachmentId, async session => {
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
    return inDebugSession(attachmentId, async session => {
        const safeName = Path.basename(name || `image-${attachmentId}`);
        const ext = Path.extname(safeName);
        const inputPath = safeJoinPath(session, `input${ext || ''}`);
        const outputName = `${Path.parse(safeName).name || 'image'}-optimized.png`;
        const outputPath = safeJoinPath(session, outputName);

        await download(url, inputPath);

        const metadata = await optimizeImage(inputPath, outputPath);
        const optimizedBuffer = await fs.readFile(outputPath);
        return { outputName, optimizedBuffer, width: metadata.width, height: metadata.height, size: metadata.size };
    });
}
