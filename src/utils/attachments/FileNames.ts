import Path from 'path'
import type { Attachment, BaseAttachment } from '../../submissions/Attachment.js'
import type { Image } from '../../submissions/Image.js'
import { deepClone } from '../ObjectUtils.js'
import { escapeString } from '../StringUtils.js'

/** File names of attachments and images: the key a file is stored under, extensions, and unique names. */

export const SESSION_SUFFIX = ".crea.zip";

/** Called after the archive has been identified. Preserve the stem, including embedded dots. */
export function sessionFileName(name: string): string {
    const stem = name.trim().replace(/(?:\.crea|\.zip)+$/i, "").replace(/\.+$/, "") || "session";
    return stem.slice(0, 210) + SESSION_SUFFIX;
}

/** Preserve the compound extension if the user supplies just a new stem or pastes a complete filename. */
export function editedFileName(original: string, input: string): string {
    if (original.toLowerCase().endsWith(SESSION_SUFFIX)) return sessionFileName(input);
    const extension = getFileExtension(original);
    return extension ? `${input}.${extension}` : input;
}

export function uniqueFileName(name: string, used: ReadonlySet<string>, start = 1): string {
    const { basename, ext } = splitFileName(name);
    const suffix = ext ? "." + ext : "";
    let next = name;
    for (let index = start; used.has(next.toLowerCase()); index++) next = `${basename}_${index}${suffix}`;
    return next;
}

export function getFileKey(file: Attachment | Image, new_ext: string = '') {
    const name = `${file.id}-${escapeString(file.name)}`.toLowerCase();
    // First, get file extension if it exists
    const split = name.split('.')
    let ext = split.length > 1 ? split.pop() : '';
    if (new_ext) {
        ext = new_ext.toLowerCase();
    }
    const prefix = split.join('.');
    // Then, escape the string
    const escapedPrefix = escapeString(prefix)
    const escapedExt = ext ? `.${escapeString(ext)}` : ''
    return `${escapedPrefix}${escapedExt}`;
}

export function splitFileName(fileName: string): { basename: string; ext: string } {
    if (fileName.toLowerCase().endsWith(SESSION_SUFFIX)) {
        return { basename: fileName.slice(0, -SESSION_SUFFIX.length), ext: SESSION_SUFFIX.slice(1) };
    }
    const split = fileName.split('.');
    let ext = split.length > 1 ? split.pop() || '' : '';
    const basename = split.join('.');
    return { basename, ext };
}

export function getFileExtension(fileName: string): string {
    return Path.extname(fileName).slice(1).toLowerCase();
}

export function getFileNameWithoutExtension(fileName: string): string {
    return fileName.toLowerCase().endsWith(SESSION_SUFFIX)
        ? Path.basename(fileName.slice(0, -SESSION_SUFFIX.length)) : Path.basename(fileName, Path.extname(fileName));
}

export function deduplicateAttachmentNames<T extends BaseAttachment>(attachments: T[], prefix: string, forceExtension?: string): T[] {
    const results: T[] = [];
    const used = new Set<string>();
    for (const attachment of attachments) {
        // Legacy selections may still have the name of the original ZIP. Normalize before
        // collision handling so the mod's name and the site's path have the same extension.
        const session = attachment.canDownload && "creaSessions" in attachment &&
            Array.isArray(attachment.creaSessions) && attachment.creaSessions.length > 0;
        const dest = splitFileName(session ? sessionFileName(attachment.name) : attachment.name);
        let ext = escapeString(dest.ext);
        if (!attachment.canDownload) {
            ext = 'url';
        }

        if (forceExtension) {
            ext = forceExtension;
        }

        const baseName = prefix + escapeString(dest.basename);
        const newAttachment = deepClone(attachment);
        newAttachment.name = uniqueFileName(`${baseName}${ext ? '.' + ext : ''}`, used);
        used.add(newAttachment.name.toLowerCase());
        results.push(newAttachment);
    }
    return results;
}
