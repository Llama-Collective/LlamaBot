import type { ArchiveEntryData } from '../archive/ArchiveEntry.js'
import type { Attachment, BaseAttachment } from '../submissions/Attachment.js'
import type { Author } from '../submissions/Author.js'
import type { Image } from '../submissions/Image.js'
import type { Tag } from '../submissions/Tag.js'
import { getFileKey } from './attachments/FileNames.js'
import type { SubmissionRecord } from './MarkdownUtils.js'
import { areObjectsIdentical } from './ObjectUtils.js'

/** What changed between two versions of an archive entry, and the commit message that says so. */

export type Change<T> = {
    old: T;
    new: T;
}

export type Changes = {
    name?: Change<string>;
    code?: Change<string>;
    authors?: Change<Author[]>;
    endorsers?: Change<Author[]>;
    tags?: Change<Tag[]>;
    records?: Record<string, Change<SubmissionRecord | null>>;
    images?: Change<Image[]>;
    attachments?: Change<Attachment[]>;
}

export function getChange<T>(old: T, updated: T): Change<T> | undefined {
    if (areObjectsIdentical(old, updated)) {
        return undefined;
    }
    return { old, new: updated };
}

export function hasAttachmentNameChanged(old: BaseAttachment[], updated: BaseAttachment[]): Change<BaseAttachment[]> | undefined {
    // Create sets for old and new arrays
    const oldSet = new Set(old.map(item => getFileKey(item)));
    const newSet = new Set(updated.map(item => getFileKey(item)));

    // Check if the sets are identical
    if (newSet.size === oldSet.size && oldSet.intersection(newSet).size === oldSet.size) {
        return undefined; // No changes
    }
    return { old, new: updated };
}

/** Compare the published order, names, contents and captions. Discord refreshes a download's URL independently. */
export function mediaChange<T extends BaseAttachment & { alt?: string }>(old: T[], updated: T[]): Change<T[]> | undefined {
    if (old.length === updated.length && old.every((file, i) => {
        const next = updated[i];
        return file.id === next.id && file.name === next.name && file.hash === next.hash && file.size === next.size &&
            file.description === next.description && file.alt === next.alt && file.canDownload === next.canDownload &&
            (file.canDownload || file.url === next.url);
    })) return undefined;
    return { old, new: updated };
}

export function getChangeNames<T extends { name: string }>(old: T[], updated: T[]): Change<T[]> | undefined {
    // Create sets for old and new arrays
    const oldSet = new Set(old.map(item => item.name));
    const newSet = new Set(updated.map(item => item.name));

    // Check if the sets are identical
    if (newSet.size === oldSet.size && oldSet.intersection(newSet).size === oldSet.size) {
        return undefined; // No changes
    }
    return { old, new: updated };
}

export function getChanges(
    existing: ArchiveEntryData,
    updated: ArchiveEntryData,
): Changes {
    return {
        name: getChange(existing.name, updated.name),
        code: getChange(existing.code, updated.code),
        authors: getChange(existing.authors, updated.authors),
        endorsers: getChange(existing.endorsers, updated.endorsers),
        tags: getChangeNames(existing.tags, updated.tags),
        records: getChangeRecords(existing.records, updated.records),
        images: mediaChange(existing.images, updated.images),
        attachments: mediaChange(existing.attachments, updated.attachments)
    }
}

export function getChangeRecords(
    existing: Record<string, SubmissionRecord>,
    updated: Record<string, SubmissionRecord>,
): Record<string, Change<SubmissionRecord | null>> {
    const changes: Record<string, Change<SubmissionRecord | null>> = {};
    const allKeys = new Set([...Object.keys(existing), ...Object.keys(updated)]);

    for (const key of allKeys) {
        const change = getChange(existing[key] ?? null, updated[key] ?? null);
        if (change) changes[key] = change;
    }
    return changes;
}

export function generateCommitMessage(
    existing: ArchiveEntryData,
    updated: ArchiveEntryData,
): string {
    // --- Diff checks ---------------------------------------------------------
    const changes = getChanges(existing, updated);
    // --- Build message fragments --------------------------------------------
    const fragments: string[] = [];

    if (changes.code) {
        fragments.push(`code changed from “${changes.code.old}” to “${changes.code.new}”`);
    }
    if (changes.name) {
        fragments.push(`renamed “${changes.name.old}” to “${changes.name.new}”`);
    }
    if (changes.authors) fragments.push("updated authors");
    if (changes.endorsers) fragments.push("updated endorsers");
    if (changes.tags) fragments.push("updated tags");
    if (changes.records) {
        for (const [key, change] of Object.entries(changes.records)) {
            if (change.old !== null && change.new !== null) {
                fragments.push(`updated ${key}`);
            } else if (change.old !== null) {
                fragments.push(`removed ${key}`);
            } else if (change.new !== null) {
                fragments.push(`added ${key}`);
            }
        }
    }

    if (changes.images) fragments.push("updated images");
    if (changes.attachments) fragments.push("updated attachments");

    // --- Assemble final commit message --------------------------------------
    if (fragments.length === 0) {
        return "No changes";
    }

    // Capitalize first fragment for a cleaner message.
    fragments[0] =
        fragments[0].charAt(0).toUpperCase() + fragments[0].slice(1);

    // Join with commas, inserting “and” before the last item if we have >1.
    let message: string;
    if (fragments.length === 1) {
        message = fragments[0];
    } else {
        const last = fragments.pop();
        message = `${fragments.join(", ")} and ${last}`;
    }

    return message;
}
