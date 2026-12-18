import type { Attachment, BaseAttachment } from '../../submissions/Attachment.js'
import { getFileExtension } from './FileNames.js'

/** What kind of file an attachment is, and which attachments a list or viewer keeps. */

// Matches both cdn.discordapp.com and media.discordapp.net attachment URLs
export const DISCORD_ATTACHMENT_REGEX = /^https:\/\/(?:cdn\.discordapp\.com|media\.discordapp\.net)\/attachments\//;

export function isAttachmentImage(attachment: BaseAttachment): boolean {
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

export function isAttachmentZip(attachment: BaseAttachment): boolean {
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

export type AttachmentCategory = 'video' | 'image' | 'wdl' | 'litematic' | 'schematic' | 'other';

export function getAttachmentCategory(attachment: Attachment): AttachmentCategory {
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
    if (attachment.wdl) {
        return 'wdl';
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
 * Whether the attachment is a schematic, litematic or world download that Crea can open.
 */
export function isAttachmentViewable(attachment: Attachment): boolean {
    if (!attachment.canDownload) return false;
    if (attachment.litematic) return !attachment.litematic.error;
    if (attachment.schematic) return !attachment.schematic.error;
    if (attachment.wdl) return !attachment.wdl.error;
    return false;
}
