import Path from 'path'
import type { Attachment, BaseAttachment } from '../../submissions/Attachment.js'
import type { Image } from '../../submissions/Image.js'
import { deepClone } from '../ObjectUtils.js'
import { escapeString } from '../StringUtils.js'

/** File names of attachments and images: the key a file is stored under, extensions, and unique names. */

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
    const split = fileName.split('.');
    let ext = split.length > 1 ? split.pop() || '' : '';
    const basename = split.join('.');
    return { basename, ext };
}

export function getFileExtension(fileName: string): string {
    return Path.extname(fileName).slice(1).toLowerCase();
}

export function getFileNameWithoutExtension(fileName: string): string {
    return Path.basename(fileName, Path.extname(fileName));
}

export function deduplicateAttachmentNames<T extends BaseAttachment>(attachments: T[], prefix: string, forceExtension?: string): T[] {
    const results: T[] = [];
    for (const attachment of attachments) {
        const dest = attachment.name.split('.');
        let ext = dest.length > 1 ? escapeString(dest.pop() || '') : '';
        if (!attachment.canDownload) {
            ext = 'url';
        }

        if (forceExtension) {
            ext = forceExtension;
        }

        const baseName = prefix + escapeString(dest.join('.'));
        let chosenBaseName = baseName;
        for (let i = 0; i < 15; i++) {
            const newBaseName = i === 0 ? baseName : `${baseName}_${i}`;
            const fullName = `${newBaseName}${ext ? '.' + ext : ''}`;
            if (!results.find(a => a.name === fullName)) {
                chosenBaseName = newBaseName;
                break;
            }
        }
        const newAttachment = deepClone(attachment);
        newAttachment.name = `${chosenBaseName}${ext ? '.' + ext : ''}`;
        results.push(newAttachment);
    }
    return results;
}
