import type { Attachment, BaseAttachment } from '../../submissions/Attachment.js'
import { getFileExtension } from './FileNames.js'
import { escapeDiscordString, truncateFileName } from '../StringUtils.js'

/** What kind of file an attachment is, and which attachments a list or viewer keeps. */

// Matches both cdn.discordapp.com and media.discordapp.net attachment URLs
export const DISCORD_ATTACHMENT_REGEX = /^https:\/\/(?:cdn\.discordapp\.com|media\.discordapp\.net)\/attachments\//;

/** A literal Discord upload URL lets the client renew the attachment.
 * Do not wrap it in Markdown, put it behind a button, or change the signed request. */
export function discordAttachmentLink(value: string | undefined): string | undefined {
    return value && DISCORD_ATTACHMENT_REGEX.test(value) && !/[\s<>\u0000-\u001f]/.test(value) && URL.canParse(value)
        ? value : undefined;
}

/** Discord displays the original filename as an attachment chip. Name only a changed download beside it. */
export function displayAttachmentLink(url: string | undefined, name: string): string | undefined {
    const raw = discordAttachmentLink(url);
    if (!raw) return;
    const original = new URL(raw).pathname.split("/").at(-1) ?? "";
    let decoded = original;
    try { decoded = decodeURIComponent(original); } catch { /* Preserve a literal percent sign. */ }
    if (!name || decoded.normalize() === name.normalize()) return raw;
    const alias = escapeDiscordString(truncateFileName(name.replace(/[\n\r[\]]/g, " "), 120));
    return `${raw} (${alias})`;
}

export function isAttachmentImage(attachment: BaseAttachment): boolean {
    if (isAttachmentZip(attachment)) return false;
    // check content type
    if (attachment.contentType.startsWith('image/')) {
        return true;
    }

    // check file name, the extension
    const ext = getFileExtension(attachment.name);
    const imageExts = ['png', 'jpg', 'jpeg', 'gif', 'bmp', 'webp'];
    if (imageExts.includes(ext)) {
        return true;
    }

    return false;
}

export function isAttachmentLitematic(attachment: BaseAttachment): boolean {
    const ext = getFileExtension(attachment.name);
    return ext === 'litematic';
}

export function isAttachmentSchematic(attachment: BaseAttachment): boolean {
    const ext = getFileExtension(attachment.name);
    return ext === 'schematic' || ext === 'schem' || ext === 'nbt';
}

export function isAttachmentZip(attachment: Pick<BaseAttachment, "name">): boolean {
    const ext = getFileExtension(attachment.name);
    return ext === 'zip';
}

export function isAttachmentVideo(attachment: BaseAttachment): boolean {
    // check content type
    if (attachment.contentType.startsWith('video/')) {
        return true;
    }

    // check file name, the extension
    const ext = getFileExtension(attachment.name);
    const videoExts = ['mp4', 'mov', 'wmv', 'flv', 'avi', 'mkv', 'webm'];
    if (videoExts.includes(ext)) {
        return true;
    }

    return false;
}

export function filterAttachments<T>(attachments: (T & {
    contentType: string;
    name: string;
})[]): T[] {
    return attachments.filter(attachment => {
        if (!attachment.contentType) {
            return false;
        }
        if (attachment.contentType === 'application/x-msdos-program') {
            return false;
        }
        // make sure .exe files are excluded
        if (attachment.name.endsWith('.exe')) {
            return false;
        }
        return true;
    });
}

export function filterImages<T extends BaseAttachment>(attachments: T[]): T[] {
    return attachments.filter(attachment => {
        return isAttachmentImage(attachment);
    });
}

export function filterAttachmentsForViewer(attachments: Attachment[]): Attachment[] {
    return attachments.filter((attachment) => {
        if (attachment.contentType.startsWith("image") || attachment.contentType.startsWith("video")) {
            return true;
        }

        if (attachment.contentType === 'youtube') {
            return true;
        }

        if (attachment.contentType !== 'discord') {
            return false;
        }

        const allowedExt = [
            ".png",
            ".jpg",
            ".jpeg",
            ".mp4",
            ".mp3"
        ]

        if (allowedExt.some((o) => attachment.name.endsWith(o))) {
            return true;
        }

        return false;
    })
}

/** One order and one set of names for the submission and the published post. */
export const ATTACHMENT_GROUPS = {
    litematic: "Litematics", schematic: "Schematics", crea: "Crea sessions",
    wdl: "WDLs", video: "Videos", image: "Images", other: "Other files",
} as const;
export type AttachmentCategory = keyof typeof ATTACHMENT_GROUPS;

export function groupedAttachments(attachments: readonly Attachment[]): [string, Attachment[]][] {
    const groups = new Map<AttachmentCategory, Attachment[]>();
    for (const attachment of attachments) {
        const key = getAttachmentCategory(attachment);
        const group = groups.get(key) ?? [];
        group.push(attachment);
        groups.set(key, group);
    }
    return (Object.keys(ATTACHMENT_GROUPS) as AttachmentCategory[])
        .filter(key => groups.has(key)).map(key => [ATTACHMENT_GROUPS[key], groups.get(key)!]);
}

/** Never rewrite a Crea session, including a ZIP that also contains a Minecraft world. */
export function canOptimizeWorld(attachment: Attachment): boolean {
    return !!attachment.wdl && !attachment.creaSessions?.length && !attachment.wdl.error && !attachment.wdl.optimized;
}

export function getAttachmentCategory(attachment: Attachment): AttachmentCategory {
    if (attachment.creaSessions?.length) return 'crea';
    if (attachment.wdl) return 'wdl';
    if (
        attachment.contentType === 'youtube' ||
        attachment.contentType === 'bilibili' ||
        isAttachmentVideo(attachment)
    ) {
        return 'video';
    }
    if (isAttachmentImage(attachment)) {
        return 'image';
    }
    if (attachment.litematic || isAttachmentLitematic(attachment)) {
        return 'litematic';
    }

    if (attachment.schematic || isAttachmentSchematic(attachment)) {
        return 'schematic';
    }

    return 'other';
}

/**
 * Whether the attachment is a saved session, schematic, litematic or world download that Crea can open.
 */
export function isAttachmentViewable(attachment: Attachment): boolean {
    if (!attachment.canDownload) return false;
    if (attachment.creaSessions?.length) return true;
    if (attachment.litematic) return !attachment.litematic.error;
    if (attachment.schematic) return !attachment.schematic.error;
    if (attachment.wdl) return !attachment.wdl.error;
    return false;
}
