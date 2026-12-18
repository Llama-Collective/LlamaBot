import fs from 'fs/promises'
import got from 'got'
import sharp from 'sharp'
import type { Attachment } from '../../submissions/Attachment.js'
import { MCMeta } from '../MCMeta.js'
import { safeJoinPath } from '../SafePath.js'
import { findWorldsInZip, parseNbtWithLimit } from '../WDLUtils.js'
import { isAttachmentImage, isAttachmentLitematic, isAttachmentSchematic, isAttachmentZip } from './AttachmentKinds.js'

/** Reading what a downloaded attachment holds: Minecraft version and size of schematics and worlds, image size, video titles. */

/**
 * The most bytes a litematic or schematic may take once gunzipped. The largest real litematics are tens of MB
 * uncompressed; parsing builds a JS object several times the data's size, so data beyond this would exhaust memory.
 * A file over the limit keeps its attachment; only its version and size are not read.
 */
const MAX_SCHEMATIC_NBT_BYTES = 256 * 1024 * 1024; // 256 MB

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
    await mcMeta.fetchVersionData();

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
                // Process zip files
                await analyzeWDL(attachment, attachmentPath);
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

async function analyzeWDL(attachment: Attachment, attachmentPath: string): Promise<void> {
    try {
        const analysis = await findWorldsInZip(attachmentPath);

        if (analysis.length === 0) {
            return;
        }

        attachment.wdls = analysis;

        if (!attachment.wdl) {
            attachment.wdl = {};
        }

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

        attachment.wdl.version = versionsArray.join(', ');
    } catch (error) {
        console.error('Error processing WDL file:', error);
    }
}
