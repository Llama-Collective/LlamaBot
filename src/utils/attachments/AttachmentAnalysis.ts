import fs from 'fs/promises'
import { createHash } from 'node:crypto'
import path from 'node:path'
import got from 'got'
import sharp from 'sharp'
import type { Attachment } from '../../submissions/Attachment.js'
import { MCMeta } from '../MCMeta.js'
import { managedFile, mediaPath } from '../SafePath.js'
import { copyManagedFile } from '../AtomicFile.js'
import { WorkQueue } from '../WorkQueue.js'
import { escapeString } from '../StringUtils.js'
import { getFileKey, sessionFileName, uniqueFileName } from './FileNames.js'
import { inspectAttachmentZip } from '../WDLUtils.js'
import { parseNbtWithLimit } from './NbtMetadata.js'
import { isAttachmentImage, isAttachmentLitematic, isAttachmentSchematic, isAttachmentZip } from './AttachmentKinds.js'

/** Reading what a downloaded attachment holds: Minecraft version and size of schematics and worlds, image size, video titles. */

/**
 * The most bytes a litematic or schematic may take once gunzipped. The largest real litematics are tens of MB
 * uncompressed.
 * A file over the limit keeps its attachment; only its version and size are not read.
 */
const MAX_SCHEMATIC_NBT_BYTES = 64 * 1024 * 1024;
const zipReads = new WorkQueue();
const sessionRenames = new WorkQueue();

/** noembed.com's description of a video link; every field may be missing. */
type NoEmbedResponse = {
    title?: string;
    author_name?: string;
    author_url?: string;
    thumbnail_url?: string;
    thumbnail_width?: number;
    thumbnail_height?: number;
    width?: number;
    height?: number;
};

export async function analyzeYoutube(attachment: Attachment) {
    // https://noembed.com/embed?dataType=json&
    const url = attachment.url;
    const noEmbedAPI = 'https://noembed.com/embed?dataType=json&url=' + encodeURIComponent(url);
    try {
        const response = await got(noEmbedAPI, { responseType: 'json' });
        if (response.statusCode !== 200) {
            console.error(`Failed to fetch YouTube link details for ${url}: HTTP ${response.statusCode}`);
            return;
        }
        const data = response.body as NoEmbedResponse;
        attachment.youtube = {
            title: data.title || 'Unknown Title',
            author_name: data.author_name || 'Unknown Author',
            author_url: data.author_url || '#',
            thumbnail_url: data.thumbnail_url || '',
            thumbnail_width: data.thumbnail_width || 0,
            thumbnail_height: data.thumbnail_height || 0,
            width: data.width || 0,
            height: data.height || 0,
        };
    } catch (error) {
        console.error(`Failed to fetch YouTube link details for ${url}:`, error);
    }
}

export async function analyzeAttachments(attachments: Attachment[], attachments_folder: string, retained?: ReadonlySet<string>): Promise<Attachment[]> {
    const mcMeta = new MCMeta();
    if (attachments.some(file => file.canDownload && file.path && (isAttachmentLitematic(file) || isAttachmentSchematic(file)))) {
        await mcMeta.fetchVersionData();
    }

    await Promise.all(attachments.map(async (attachment) => {
        if (attachment.canDownload && attachment.path) {
            const attachmentPath = mediaPath(attachments_folder, attachment.path, true);
            await managedFile(attachmentPath);
            if (!attachment.size) {
                const fileMetadata = await fs.stat(attachmentPath).catch(() => null);
                if (fileMetadata) {
                    attachment.size = fileMetadata.size;
                }
            }
            if (isAttachmentLitematic(attachment) || isAttachmentSchematic(attachment)) {
                await zipReads.run(() => analyzeSchematic(attachment, attachmentPath, mcMeta));
            } else if (isAttachmentZip(attachment)) {
                const previous = attachment.name;
                await analyzeZip(attachment, attachmentPath);
                if (attachment.creaSessions?.length) {
                    try {
                        // Two files in an entry can normalize to the same compound filename.
                        await sessionRenames.run(() => alignSessionFile(attachment, attachments_folder, retained));
                    } catch (error) {
                        // Keep the old cache key usable on a filesystem failure.
                        attachment.name = previous;
                        throw error;
                    }
                }
            } else if (isAttachmentImage(attachment)) {
                // Process image files
                await analyzeImage(attachment, attachmentPath);
            }
        } else if (attachment.contentType === 'youtube') {
            // Process YouTube links
            await analyzeYoutube(attachment);
        }
    }));
    return attachments;
}

async function analyzeImage(attachment: Attachment, attachmentPath: string): Promise<void> {
    try {
        const image = sharp(attachmentPath, { limitInputPixels: 40_000_000 });
        const metadata = await image.metadata();
        if (metadata.width && metadata.height) {
            attachment.image = {
                width: metadata.width,
                height: metadata.height,
            }
        }
    } catch (error) {
        console.error('Error processing image file:', error)
    }
}

/** Reads a litematic or schematic, refusing a file larger than its data may be once decompressed. */
async function readNbtFile(filePath: string): Promise<Buffer> {
    const stats = await fs.stat(filePath);
    if (stats.size > MAX_SCHEMATIC_NBT_BYTES) {
        throw new Error(`File exceeds ${MAX_SCHEMATIC_NBT_BYTES} bytes`);
    }
    return fs.readFile(filePath);
}

async function analyzeSchematic(attachment: Attachment, attachmentPath: string, mcMeta: MCMeta): Promise<void> {
    const kind = isAttachmentLitematic(attachment) ? "litematic" : "schematic";
    try {
        const bytes = await readNbtFile(attachmentPath);
        // Re-selected cached uploads may predate hashes. Use the original
        // bytes Crea receives, before decompressing or interpreting the NBT.
        attachment.hash = createHash("sha256").update(bytes).digest("hex");
        const data = await parseNbtWithLimit(bytes, MAX_SCHEMATIC_NBT_BYTES);
        const prefix = data.has('Schematic.DataVersion') ? 'Schematic.' : '';
        const version = data.get(kind === 'litematic' ? 'MinecraftDataVersion' : prefix + 'DataVersion');
        const fields = kind === 'litematic' ? ['x', 'y', 'z'].map(dim => 'Metadata.EnclosingSize.' + dim)
            : (data.has(prefix + 'size.0') ? ['size.0', 'size.1', 'size.2'] : ['Width', 'Height', 'Length']).map(dim => prefix + dim);
        const dimensions = fields.map(key => data.get(key));
        if (typeof version !== 'number' || dimensions.some(value => typeof value !== 'number')) throw new Error('Missing schematic metadata');
        attachment[kind] = { size: dimensions.join('x'), version: mcMeta.getByDataVersion(version)?.minecraftVersion ?? 'Unknown' };
    } catch {
        attachment[kind] = { error: `Error processing ${kind} file` };
    }
}

function compareSemver(a: string, b: string): number {
    const parse = (v: string) => v.split('.').map(num => parseInt(num));
    const aParts = parse(a);
    const bParts = parse(b);
    for (let i = 0; i < Math.max(aParts.length, bParts.length); i++) {
        const aNum = aParts[i] || 0;
        const bNum = bParts[i] || 0;
        if (aNum > bNum) return -1;
        if (aNum < bNum) return 1;
    }
    return 0;
}

/** The managed copy changes name, never the original URL. Reanalysis also handles paths inside an archive entry. */
async function alignSessionFile(file: Attachment, folder: string, retained?: ReadonlySet<string>): Promise<void> {
    if (!file.path) return;
    const old = mediaPath(folder, file.path, true);
    const directory = path.dirname(file.path);
    // Submissions and comments use id-prefixed cache keys. Published entries use their public filename.
    let next = getFileKey(file);
    let name = file.name;
    if (directory !== ".") {
        const used = new Set((await fs.readdir(path.dirname(old))).filter(entry => entry !== path.basename(old)).map(entry => entry.toLowerCase()));
        name = uniqueFileName(escapeString(name), used);
        next = path.join(directory, name);
    }
    const destination = mediaPath(folder, next, true);
    await managedFile(destination);
    if (old !== destination) {
        // A live submission can still point at the legacy name until the next save.
        if (retained?.has(file.path)) await copyManagedFile(old, destination);
        else await fs.rename(old, destination);
    }
    file.path = next;
    file.name = name;
}

/** Use the same reader before sending a bot-owned copy to Discord. A plain ZIP stays a ZIP. */
export async function checkedUploadName(name: string, source: string | Buffer): Promise<string> {
    if (!isAttachmentZip({ name })) return name;
    const contents = await zipReads.run(() => inspectAttachmentZip(source, {
        remainingBytes: 32 * 1024 * 1024, perEntryLimit: 16 * 1024 * 1024,
    })).catch(() => null);
    return contents?.sessions.length ? sessionFileName(name) : name;
}

/** ZIPs are identified by what is inside. A mixed download preserves both types of metadata. */
export async function analyzeZip(attachment: Attachment, source: string | Buffer, preview = false): Promise<void> {
    const optimized = attachment.wdl?.optimized;
    delete attachment.wdl;
    delete attachment.wdls;
    delete attachment.creaSessions;
    try {
        const { worlds: analysis, sessions } = await zipReads.run(() => inspectAttachmentZip(source, preview
            ? { remainingBytes: 32 * 1024 * 1024, perEntryLimit: 16 * 1024 * 1024 } : undefined));
        if (sessions.length) {
            attachment.creaSessions = sessions;
            attachment.name = sessionFileName(attachment.name);
        }

        if (analysis.length === 0) {
            return;
        }

        attachment.wdls = analysis;

        attachment.wdl = optimized && !sessions.length ? { optimized } : {};

        const versions = new Set<string>();
        for (const world of analysis) {
            if (world.version) {
                versions.add(world.version);
            }
        }

        if (!versions.size) {
            attachment.wdl.error = analysis[0].error || 'No valid worlds found';
            return;
        }

        // sort versions descending
        const versionsArray = Array.from(versions);
        versionsArray.sort(compareSemver);

        attachment.wdl.version = versionsArray.join(', ').replace(/[^a-z0-9. +,_-]/gi, "").slice(0, 128) || "Unknown";
    } catch {
        // An invalid or over-budget archive remains an ordinary attachment. Do not report arbitrary ZIP paths.
        if (!preview) console.warn(`Could not identify ZIP attachment ${attachment.id}. Keeping it as a download.`);
    }
}
