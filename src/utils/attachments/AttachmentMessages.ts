import type { Attachment, BaseAttachment } from '../../submissions/Attachment.js'
import { escapeDiscordString, escapeString, formatSize } from '../StringUtils.js'
import { getAttachmentCategory, isAttachmentVideo, isAttachmentViewable } from './AttachmentKinds.js'

/** How attachments are listed: in the submission thread, in the archive post, in menus, and their "View" links. */

const CREA_VIEWER_URL = 'https://crea.llamamc.org/';
// Unlocks the Crea beta for a single page load; stops working when the beta ends (2026-12-01 05:00 UTC).
const CREA_TEMP_KEY = 'llamabot-beta';
const LEGACY_VIEWER_URL = 'https://llamamc.org/renderer?url=';
// Discord's limit for link URLs; past it, fall back to the shorter legacy renderer link.
const MAX_VIEWER_URL_LENGTH = 512;

/**
 * Builds a "View Schematic" link that opens the file in Crea.
 * fileUrl must be a direct, CORS-enabled download (raw/media.githubusercontent.com)
 * whose last path segment is the file name with its extension.
 */
export function getCreaURL(fileUrl: string): string {
    let normalizedFileUrl = fileUrl;
    try {
        // Percent-encode any raw characters (spaces etc.) in the file path itself.
        normalizedFileUrl = new URL(fileUrl).href;
    } catch {
        // Leave as-is; searchParams will still encode it.
    }

    const link = new URL(CREA_VIEWER_URL);
    link.searchParams.set('url', normalizedFileUrl);
    link.searchParams.set('temp_key', CREA_TEMP_KEY);

    if (link.href.length <= MAX_VIEWER_URL_LENGTH) {
        return link.href;
    }
    return LEGACY_VIEWER_URL + fileUrl;
}

// Public base URL of the bot API (APIServer). Crea is allowed to fetch attachment files from it without auth.
const BOT_API_PUBLIC_URL = (process.env.API_PUBLIC_URL?.trim() || 'https://botapi.llamamc.org').replace(/\/+$/, '');

/**
 * Direct download URL for a submission attachment served by the bot API.
 * The file name is appended as the last path segment so Crea can detect the file type.
 */
export function getSubmissionAttachmentApiURL(serverId: string, submissionId: string, attachment: Attachment): string {
    return `${BOT_API_PUBLIC_URL}/server/${encodeURIComponent(serverId)}/submission/${encodeURIComponent(submissionId)}/attachments/${encodeURIComponent(attachment.id)}/${encodeURIComponent(attachment.name)}`;
}

export function getAttachmentDescriptionForMenus(attachment: BaseAttachment): string {
    const dateTime = new Date(attachment.timestamp).toLocaleString([], {
        timeZoneName: 'short'
    });
    if (attachment.description) {
        return `${dateTime} - ${attachment.description}`;
    }
    return `${dateTime} - No description`;
}

export type AttachmentSetMessageOptions = {
    // When set, viewable attachments get a [[View]] link to Crea served via the bot API.
    serverId?: string;
    submissionId?: string;
};

export type AttachmentPostMessageOptions = {
    uploadedURL?: string;
    githubLink?: string | null;
};

export function getAttachmentPostMessage(
    attachment: Attachment,
    options: AttachmentPostMessageOptions = {}
): string {
    const timestamp = `<t:${Math.floor(attachment.timestamp / 1000)}:s>`;
    const uploadedURL = options.uploadedURL || attachment.url;
    const githubMirror = options.githubLink ? ` [[Github Mirror]](${options.githubLink})` : '';
    const viewerLink = options.githubLink
            ? ` [[View]](${getCreaURL(options.githubLink)})`
            : '';

    let message = '';
    if (attachment.contentType === 'bilibili') {
        message = `- [${escapeDiscordString(attachment.name)}](${attachment.url}): Bilibili video\n`;
    } else if (attachment.contentType === 'youtube') {
        if (!attachment.youtube) {
            message = `- [${escapeDiscordString(attachment.name)}](${attachment.url}): YouTube link\n`;
        } else {
            const authorship = attachment.youtube.author_url !== '#' ? ` by [${escapeDiscordString(attachment.youtube.author_name)}](${attachment.youtube.author_url})` : ` by ${escapeDiscordString(attachment.youtube.author_name)}`;
            message = `- [${escapeDiscordString(attachment.youtube.title)}](${attachment.url}): YouTube video${authorship}\n`;
        }
    } else if (attachment.contentType === 'mediafire') {
        message = `- [${escapeDiscordString(attachment.name)}](${attachment.url}): Mediafire link, ${timestamp}\n`;
    } else if (attachment.litematic) {
        message = `- ${uploadedURL}${viewerLink}: MC ${attachment.litematic?.version || "Version Unknown"}, Size ${attachment.litematic?.size || "Unknown"}, ${timestamp}\n`;
    } else if (attachment.schematic) {
        message = `- ${uploadedURL}${viewerLink}: MC ${attachment.schematic?.version || "Version Unknown"}, Size ${attachment.schematic?.size || "Unknown"}, ${timestamp}\n`;
    } else if (attachment.wdl) {
        message = `- ${uploadedURL}${viewerLink}: MC ${attachment.wdl?.version || "Version Unknown"}, ${timestamp}\n`;
    } else if (attachment.image) {
        message = `- ${uploadedURL}${githubMirror}: Image, ${attachment.image.width}x${attachment.image.height}, ${timestamp}\n`;
    } else if (isAttachmentVideo(attachment)) {
        if (attachment.canDownload) {
            message = `- ${uploadedURL}${githubMirror}: Video, ${timestamp}\n`;
        } else {
            message = `- [${escapeDiscordString(attachment.name)}](${attachment.url}): Video link\n`;
        }
    } else if (attachment.contentType === 'discord') {
        message = `- ${uploadedURL}${githubMirror}: Discord attachment, ${timestamp}\n`;
    } else {
        message = `- ${uploadedURL}${githubMirror}: ContentType ${attachment.contentType}, ${timestamp}\n`;
    }

    if (attachment.description) {
        message += `  - ${attachment.description.trim()}\n`;
    }

    return message;
}

export function getAttachmentSetMessage(attachment: Attachment, options: AttachmentSetMessageOptions = {}): string {
    const timestamp = `<t:${Math.floor(attachment.timestamp / 1000)}:s>`;
    const sizeSuffix = typeof attachment.size === 'number' ? `, ${formatSize(attachment.size)}${attachment.unoptimizedSize && attachment.unoptimizedSize !== attachment.size ? ` (was ${formatSize(attachment.unoptimizedSize)})` : ''}` : '';
    let linkOrName = `[${escapeDiscordString(escapeString(attachment.name))}](${attachment.url})`;
    if (attachment.canDownload) {
        // check url name
        let urlName = '';
        try {
            const url = new URL(attachment.url);
            urlName = url.pathname.split('/').pop() || '';
        } catch (error) {
            // not a valid url, ignore
        }
        if (urlName && urlName !== attachment.name) {
            linkOrName = attachment.url + ` (${escapeDiscordString(attachment.name)})`;
        } else {
            linkOrName = attachment.url;
        }
    }

    if (options.serverId && options.submissionId && isAttachmentViewable(attachment)) {
        linkOrName += ` [[View]](${getCreaURL(getSubmissionAttachmentApiURL(options.serverId, options.submissionId, attachment))})`;
    }

    let message = '';
    if (attachment.contentType === 'bilibili') {
        message = `- [${escapeDiscordString(attachment.name)}](${attachment.url}): Bilibili video\n`;
    } else if (attachment.contentType === 'youtube') {
        if (!attachment.youtube) {
            message = `- [${escapeDiscordString(attachment.name)}](${attachment.url}): YouTube link\n`;
        } else {
            const authorship = attachment.youtube.author_url !== '#' ? ` by [${escapeDiscordString(attachment.youtube.author_name)}](${attachment.youtube.author_url})` : ` by ${escapeDiscordString(attachment.youtube.author_name)}`;
            message = `- [${escapeDiscordString(attachment.youtube.title)}](${attachment.url}): YouTube video${authorship}\n`;
        }
    } else if (attachment.wdl) {
        message = `- ${linkOrName}: ${attachment.wdl?.error || `MC ${attachment.wdl?.version}`}${sizeSuffix}, ${timestamp}\n`;
    } else if (attachment.litematic) {
        message = `- ${linkOrName}: ${attachment.litematic?.error || `MC ${attachment.litematic?.version}, ${attachment.litematic?.size}`}${sizeSuffix}, ${timestamp}\n`;
    } else if (attachment.schematic) {
        message = `- ${linkOrName}: ${attachment.schematic?.error || `MC ${attachment.schematic?.version}, ${attachment.schematic?.size}`}${sizeSuffix}, ${timestamp}\n`;
    } else if (attachment.image) {
        message = `- ${linkOrName}: Image ${attachment.image.width}x${attachment.image.height}${sizeSuffix}, ${timestamp}\n`;
    } else if (isAttachmentVideo(attachment)) {
        message = `- ${linkOrName}: Video${sizeSuffix}, ${timestamp}\n`;
    } else if (attachment.contentType === 'mediafire') {
        message = `- [${escapeDiscordString(escapeString(attachment.name))}](${attachment.url}): Mediafire link, ${timestamp}\n`;
    } else if (attachment.contentType === 'discord') {
        message = `- ${linkOrName}: Discord attachment${sizeSuffix}, ${timestamp}\n`;
    } else {
        message = `- ${linkOrName}: ContentType ${attachment.contentType}${sizeSuffix}, ${timestamp}\n`;
    }

    if (attachment.description) {
        message += `  - ${attachment.description}\n`;
    }

    return message;
}

export function getAttachmentsSetMessage(attachments: Attachment[], options: AttachmentSetMessageOptions = {}): string {
    if (attachments.length === 0) {
        return 'No attachments set.';
    }
    const litematics: Attachment[] = []
    const schematics: Attachment[] = []
    const wdls: Attachment[] = []
    const videos: Attachment[] = []
    const images: Attachment[] = []
    const others: Attachment[] = []
    attachments.forEach(attachment => {
        switch (getAttachmentCategory(attachment)) {
            case 'litematic':
                litematics.push(attachment);
                break;
            case 'schematic':
                schematics.push(attachment);
                break;
            case 'wdl':
                wdls.push(attachment);
                break;
            case 'video':
                videos.push(attachment);
                break;
            case 'image':
                images.push(attachment);
                break;
            case 'other':
                others.push(attachment);
                break;
        }
    })

    let description = '';
    if (litematics.length) {
        description += '**Litematics:**\n'
        litematics.forEach(attachment => {
            description += getAttachmentSetMessage(attachment, options);
        })
    }

    if (schematics.length) {
        description += '**Schematics:**\n'
        schematics.forEach(attachment => {
            description += getAttachmentSetMessage(attachment, options);
        })
    }

    if (wdls.length) {
        description += '**WDLs:**\n'
        wdls.forEach(attachment => {
            description += getAttachmentSetMessage(attachment, options);
        })
    }

    if (videos.length) {
        description += '**Videos:**\n'
        videos.forEach(attachment => {
            description += getAttachmentSetMessage(attachment, options);
        })
    }

    if (images.length) {
        description += '**Images:**\n'
        images.forEach(attachment => {
            description += getAttachmentSetMessage(attachment, options);
        })
    }

    if (others.length) {
        description += '**Other files:**\n'
        others.forEach(attachment => {
            description += getAttachmentSetMessage(attachment, options);
        })
    }
    return description;
}
