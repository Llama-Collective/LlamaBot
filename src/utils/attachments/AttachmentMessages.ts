import type { Attachment } from '../../submissions/Attachment.js'
import { escapeDiscordString, escapeString, formatSize, truncateFileName } from '../StringUtils.js'
import { sessionFileText } from '../../crea/SessionAttachment.js'
import { displayAttachmentLink, groupedAttachments, isAttachmentVideo, isAttachmentViewable } from './AttachmentKinds.js'

/** How attachments are listed: in the submission thread, in the archive post, in menus, and their "View" links. */

const CREA_VIEWER_URL = 'https://crea.llamamc.org/';
const LEGACY_VIEWER_URL = 'https://llamamc.org/renderer?url=';
// Discord's limit for link URLs; past it, fall back to the shorter legacy renderer link.
const MAX_VIEWER_URL_LENGTH = 512;

/**
 * Builds a "View Schematic" link that opens the file in Crea.
 * fileUrl must be a direct, CORS-enabled download (raw/media.githubusercontent.com)
 * whose last path segment is the file name with its extension.
 */
export function getCreaURL(fileUrl: string, session = false): string {
    let normalizedFileUrl = fileUrl;
    try {
        // Percent-encode any raw characters (spaces etc.) in the file path itself.
        normalizedFileUrl = new URL(fileUrl).href;
    } catch {
        // Leave as-is; searchParams will still encode it.
    }

    const link = new URL(CREA_VIEWER_URL);
    link.searchParams.set('url', normalizedFileUrl);

    if (link.href.length <= MAX_VIEWER_URL_LENGTH) {
        return link.href;
    }
    // The old renderer cannot open a session. Keep the download link when the viewer URL exceeds Discord's limit.
    return session ? "" : LEGACY_VIEWER_URL + fileUrl;
}

function viewer(fileUrl: string | null | undefined, session: boolean): string {
    const url = fileUrl && getCreaURL(fileUrl, session);
    return url ? ` [[${session ? "Open in Crea" : "View"}]](${url})` : "";
}

export function getAttachmentDescriptionForMenus(attachment: Attachment): string {
    const session = sessionFileText(attachment, true);
    if (session) return session + (attachment.description ? ` · ${attachment.description}` : "");
    const dateTime = new Date(attachment.timestamp).toLocaleString([], {
        timeZoneName: 'short'
    });
    if (attachment.description) {
        return `${dateTime} - ${attachment.description}`;
    }
    return `${dateTime} - No description`;
}

export type AttachmentPostMessageOptions = {
    uploadedURL?: string;
    githubLink?: string | null;
};

/** A Discord upload renders as a native file link. A repository download needs its own visible label. */
function archiveDownload(destination: string, name: string, githubLink?: string | null) {
    if (destination !== githubLink || !/^https:\/\/(?:raw|media)\.githubusercontent\.com\//i.test(destination)) return destination;
    const label = escapeDiscordString(truncateFileName(name.replace(/[\n\r[\]]/g, " ").trim(), 180)) || "Download";
    return `[${label}](<${new URL(destination).href}>)`;
}

export function getAttachmentPostMessage(
    attachment: Attachment,
    options: AttachmentPostMessageOptions = {}
): string {
    const timestamp = `<t:${Math.floor(attachment.timestamp / 1000)}:s>`;
    const destination = options.uploadedURL || attachment.url;
    const raw = displayAttachmentLink(destination, attachment.name);
    const uploadedURL = raw ?? archiveDownload(destination, attachment.name, options.githubLink);
    const githubMirror = options.githubLink && options.githubLink !== destination ? ` [[Github Mirror]](${options.githubLink})` : '';
    const viewerLink = viewer(options.githubLink, !!attachment.creaSessions?.length);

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
    } else if (attachment.creaSessions?.length) {
        message = `- ${uploadedURL}${viewerLink} · ${sessionFileText(attachment)}, ${timestamp}\n`;
    } else if (attachment.litematic) {
        message = `- ${uploadedURL}${viewerLink} · MC ${attachment.litematic?.version || "Version Unknown"}, Size ${attachment.litematic?.size || "Unknown"}, ${timestamp}\n`;
    } else if (attachment.schematic) {
        message = `- ${uploadedURL}${viewerLink} · MC ${attachment.schematic?.version || "Version Unknown"}, Size ${attachment.schematic?.size || "Unknown"}, ${timestamp}\n`;
    } else if (attachment.wdl) {
        message = `- ${uploadedURL}${viewerLink} · MC ${attachment.wdl?.version || "Version Unknown"}, ${timestamp}\n`;
    } else if (attachment.image) {
        message = `- ${uploadedURL}${githubMirror} · Image, ${attachment.image.width}x${attachment.image.height}, ${timestamp}\n`;
    } else if (isAttachmentVideo(attachment)) {
        if (attachment.canDownload) {
            message = `- ${uploadedURL}${githubMirror} · Video, ${timestamp}\n`;
        } else {
            message = raw ? `- ${uploadedURL} · Video\n` : `- [${escapeDiscordString(attachment.name)}](${attachment.url}): Video link\n`;
        }
    } else if (attachment.contentType === 'discord') {
        message = `- ${uploadedURL}${githubMirror} · Discord attachment, ${timestamp}\n`;
    } else {
        message = `- ${uploadedURL}${githubMirror} · ContentType ${attachment.contentType}, ${timestamp}\n`;
    }

    if (attachment.description) {
        message += `  - ${attachment.description.trim()}\n`;
    }

    return message;
}

export function getAttachmentSetMessage(attachment: Attachment): string {
    const timestamp = `<t:${Math.floor(attachment.timestamp / 1000)}:s>`;
    const sizeSuffix = typeof attachment.size === 'number' ? `, ${formatSize(attachment.size)}${attachment.unoptimizedSize && attachment.unoptimizedSize !== attachment.size ? ` (was ${formatSize(attachment.unoptimizedSize)})` : ''}` : '';
    let linkOrName = `[${escapeDiscordString(escapeString(attachment.name))}](${attachment.url})`;
    const raw = displayAttachmentLink(attachment.url, attachment.name);
    if (raw) {
        linkOrName = raw;
    } else if (attachment.canDownload) {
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

    if (isAttachmentViewable(attachment)) {
        // Only published posts have a public archive URL that can be sent to the viewer.
        linkOrName += ` · Download and open in [Crea](${CREA_VIEWER_URL})`;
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
    } else if (attachment.creaSessions?.length) {
        message = `- ${linkOrName} · ${sessionFileText(attachment)}${sizeSuffix}, ${timestamp}\n`;
    } else if (attachment.wdl) {
        message = `- ${linkOrName} · ${attachment.wdl?.error || `MC ${attachment.wdl?.version}`}${sizeSuffix}, ${timestamp}\n`;
    } else if (attachment.litematic) {
        message = `- ${linkOrName} · ${attachment.litematic?.error || `MC ${attachment.litematic?.version}, ${attachment.litematic?.size}`}${sizeSuffix}, ${timestamp}\n`;
    } else if (attachment.schematic) {
        message = `- ${linkOrName} · ${attachment.schematic?.error || `MC ${attachment.schematic?.version}, ${attachment.schematic?.size}`}${sizeSuffix}, ${timestamp}\n`;
    } else if (attachment.image) {
        message = `- ${linkOrName} · Image ${attachment.image.width}x${attachment.image.height}${sizeSuffix}, ${timestamp}\n`;
    } else if (isAttachmentVideo(attachment)) {
        message = `- ${linkOrName} · Video${sizeSuffix}, ${timestamp}\n`;
    } else if (attachment.contentType === 'mediafire') {
        message = `- [${escapeDiscordString(escapeString(attachment.name))}](${attachment.url}): Mediafire link, ${timestamp}\n`;
    } else if (attachment.contentType === 'discord') {
        message = `- ${linkOrName} · Discord attachment${sizeSuffix}, ${timestamp}\n`;
    } else {
        message = `- ${linkOrName} · ContentType ${attachment.contentType}${sizeSuffix}, ${timestamp}\n`;
    }

    if (attachment.description) {
        message += `  - ${attachment.description}\n`;
    }

    return message;
}

export function getAttachmentsSetMessage(attachments: Attachment[]): string {
    if (attachments.length === 0) {
        return 'No attachments set.';
    }
    let description = '';
    for (const [heading, files] of groupedAttachments(attachments)) {
        description += `**${heading}:**\n`;
        for (const file of files) description += getAttachmentSetMessage(file);
    }
    return description;
}
