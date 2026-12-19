import fs from 'fs/promises'
import path from 'node:path'
import got from 'got'
import sharp from 'sharp'
import type { Attachment } from '../../submissions/Attachment.js'
import { MCMeta } from '../MCMeta.js'
import { safeJoinPath } from '../SafePath.js'
import { WorkQueue } from '../WorkQueue.js'
import { escapeString } from '../StringUtils.js'
import { getFileKey, sessionFileName, uniqueFileName } from './FileNames.js'
import { inspectAttachmentZip, parseNbtWithLimit } from '../WDLUtils.js'
import { isAttachmentImage, isAttachmentLitematic, isAttachmentSchematic, isAttachmentZip } from './AttachmentKinds.js'

/** Reading what a downloaded attachment holds: Minecraft version and size of schematics and worlds, image size, video titles. */

/**
 * The most bytes a litematic or schematic may take once gunzipped. The largest real litematics are tens of MB
 * uncompressed; parsing builds a JS object several times the data's size, so data beyond this would exhaust memory.
 * A file over the limit keeps its attachment; only its version and size are not read.
 */
const MAX_SCHEMATIC_NBT_BYTES = 256 * 1024 * 1024; // 256 MB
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

export async function analyzeAttachments(attachments: Attachment[], attachments_folder: string): Promise<Attachment[]> {
    const mcMeta = new MCMeta();
    if (attachments.some(file => file.canDownload && file.path && (isAttachmentLitematic(file) || isAttachmentSchematic(file)))) {
        await mcMeta.fetchVersionData();
    }

    await Promise.all(attachments.map(async (attachment) => {
        if (attachment.canDownload && attachment.path) {
            const attachmentPath = safeJoinPath(attachments_folder, attachment.path);
            if (!attachment.size) {
                const fileMetadata = await fs.stat(attachmentPath).catch(() => null);
                if (fileMetadata) {
                    attachment.size = fileMetadata.size;
                }
            }
            if (isAttachmentLitematic(attachment)) {
                // Process litematic files
                await analyzeLitematic(attachment, attachmentPath, mcMeta);
            } else if (isAttachmentSchematic(attachment)) {
                // Process schematic files
                await analyzeSchematic(attachment, attachmentPath, mcMeta);
            } else if (isAttachmentZip(attachment)) {
                const previous = attachment.name;
                await analyzeZip(attachment, attachmentPath);
                if (attachment.creaSessions?.length) {
                    try {
                        // Two files in an entry can normalize to the same compound filename.
                        await sessionRenames.run(() => alignSessionFile(attachment, attachments_folder));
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
        const image = sharp(attachmentPath);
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

/**
 * One step into parsed NBT (prismarine-nbt's `{ type, value }` tags, compounds and lists): the named field or list
 * element, or undefined when the node is not an object. Reads like optional chaining (`node?.[key]`).
 */
export function nbtChild(node: unknown, key: string | number): unknown {
    if (node === null || typeof node !== 'object') {
        return undefined;
    }
    return (node as Record<string | number, unknown>)[key];
}

async function analyzeLitematic(attachment: Attachment, attachmentPath: string, mcMeta: MCMeta): Promise<void> {
    try {
        const litematicFile = await readNbtFile(attachmentPath);
        const parsed = await parseNbtWithLimit(litematicFile, MAX_SCHEMATIC_NBT_BYTES);
        const data: unknown = parsed.parsed;
        const root = nbtChild(data, 'value');
        const minecraftDataVersion = nbtChild(nbtChild(root, 'MinecraftDataVersion'), 'value');
        if (minecraftDataVersion === undefined) {
            throw new Error('Invalid litematic file: Missing MinecraftDataVersion');
        }

        const version = mcMeta.getByDataVersion(minecraftDataVersion as number);

        const metaDataTag = nbtChild(nbtChild(root, 'Metadata'), 'value');
        if (!metaDataTag) {
            throw new Error('Invalid litematic file: Missing Metadata tag');
        }

        const enclosingSizeTag = nbtChild(nbtChild(metaDataTag, 'EnclosingSize'), 'value');
        if (!enclosingSizeTag) {
            throw new Error('Invalid litematic file: Missing EnclosingSize tag');
        }

        const x = nbtChild(nbtChild(enclosingSizeTag, 'x'), 'value');
        const y = nbtChild(nbtChild(enclosingSizeTag, 'y'), 'value');
        const z = nbtChild(nbtChild(enclosingSizeTag, 'z'), 'value');
        if (x === undefined || y === undefined || z === undefined) {
            throw new Error('Invalid litematic file: Missing EnclosingSize dimensions');
        }

        const sizeString = `${x}x${y}x${z}`;

        attachment.litematic = {
            size: sizeString,
            version: version ? version.minecraftVersion : 'Unknown',
        }
    } catch (error) {
        console.error('Error processing litematic file:', error)
        attachment.litematic = {
            error: 'Error processing litematic file'
        }
    }
}


async function analyzeSchematic(attachment: Attachment, attachmentPath: string, mcMeta: MCMeta): Promise<void> {
    try {
        const schematicFile = await readNbtFile(attachmentPath);
        const parsed = await parseNbtWithLimit(schematicFile, MAX_SCHEMATIC_NBT_BYTES);
        const data: unknown = parsed.parsed;
        const root = nbtChild(data, 'value');
        const schematicTag = nbtChild(nbtChild(root, 'Schematic'), 'value') ?? root;
        if (!schematicTag) {
            throw new Error('Invalid schematic file: Missing Schematic tag');
        }

        const dataVersion = nbtChild(nbtChild(schematicTag, 'DataVersion'), 'value');
        if (dataVersion === undefined) {
            throw new Error('Invalid schematic file: Missing DataVersion');
        }

        const version = mcMeta.getByDataVersion(dataVersion as number);

        const sizeTag = nbtChild(nbtChild(schematicTag, 'size'), 'value');

        let width: unknown, height: unknown, length: unknown;

        if (sizeTag) {
            width = nbtChild(nbtChild(sizeTag, 0), 'value');
            height = nbtChild(nbtChild(sizeTag, 1), 'value');
            length = nbtChild(nbtChild(sizeTag, 2), 'value');
        } else {
            width = nbtChild(nbtChild(schematicTag, 'Width'), 'value');
            height = nbtChild(nbtChild(schematicTag, 'Height'), 'value');
            length = nbtChild(nbtChild(schematicTag, 'Length'), 'value');
        }

        if (width === undefined || height === undefined || length === undefined) {
            throw new Error('Invalid schematic file: Missing dimensions');
        }

        const sizeString = `${width}x${height}x${length}`;
        attachment.schematic = {
            size: sizeString,
            version: version ? version.minecraftVersion : 'Unknown',
        }
    } catch (error) {
        console.error('Error processing schematic file:', error)
        attachment.schematic = {
            error: 'Error processing schematic file'
        }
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
async function alignSessionFile(file: Attachment, folder: string): Promise<void> {
    if (!file.path) return;
    const old = safeJoinPath(folder, file.path);
    const directory = path.dirname(file.path);
    // Submissions and comments use id-prefixed cache keys. Published entries use their public filename.
    let next = getFileKey(file);
    let name = file.name;
    if (directory !== ".") {
        const used = new Set((await fs.readdir(path.dirname(old))).filter(entry => entry !== path.basename(old)).map(entry => entry.toLowerCase()));
        name = uniqueFileName(escapeString(name), used);
        next = path.join(directory, name);
    }
    const destination = safeJoinPath(folder, next);
    if (old !== destination) await fs.rename(old, destination);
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

        let versions = new Set<string>();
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
