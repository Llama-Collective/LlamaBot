import type { Snowflake } from "discord.js";
import type { ArchiveComment } from "../archive/ArchiveComments.js";
import type { BaseAttachment } from "../submissions/Attachment.js";
import { AuthorType, type Author } from "../submissions/Author.js";
import { areAuthorsSame } from "../utils/AuthorUtils.js";
import type { NestedListItem, SubmissionRecord, SubmissionRecords } from "../utils/MarkdownUtils.js";
import { type Reference, ReferenceType } from "../utils/ReferenceUtils.js";

/**
 * Replacing one author by another in stored data (/debug swapuser): author lists, user mentions, attachment and
 * comment authors, and raw <@id> mentions in text. Each function changes what it is given in place (or returns the
 * new list) and says whether anything changed.
 */

/**
 * Text (unknown) authors are matched by name case-insensitively; Discord authors by ID.
 */
export function isSwapTarget(author: Author | null | undefined, oldAuthor: Author): boolean {
    if (!author) {
        return false;
    }
    if (oldAuthor.type === AuthorType.Unknown) {
        return author.type === AuthorType.Unknown &&
            author.username.trim().toLowerCase() === oldAuthor.username.trim().toLowerCase();
    }
    return areAuthorsSame(author, oldAuthor);
}

/** How an author is named in the command's reply: a mention, or the text name in quotes. */
export function describeSwapAuthor(author: Author): string {
    return author.type === AuthorType.Unknown ? `"${author.username}"` : `<@${author.id}>`;
}

/** How an author is named in the commit message: the text name in quotes, or the username and id. */
export function describeSwapAuthorForCommit(author: Author): string {
    return author.type === AuthorType.Unknown ? `"${author.username}"` : `${author.username} (${author.id})`;
}

/** The new author in the old one's place, keeping the old one's reason and display choice. */
export function makeReplacementAuthor<T extends Author>(oldAuthor: T, newAuthor: Author): T {
    return {
        ...newAuthor,
        reason: oldAuthor.reason,
        dontDisplay: oldAuthor.dontDisplay
    } as T;
}

/**
 * The list with the old author replaced. When the new author was already in it, the two entries merge into the first:
 * reasons joined by a line, shown when either was.
 */
export function swapAuthorsInList<T extends Author>(authors: T[], oldAuthor: Author, newAuthor: Author): { changed: boolean; list: T[] } {
    let changed = false;
    const swappedList = authors.map(author => {
        if (!isSwapTarget(author, oldAuthor)) {
            return author;
        }

        changed = true;
        return makeReplacementAuthor(author, newAuthor);
    });

    const list: T[] = [];
    for (const author of swappedList) {
        const existing = list.find(existingAuthor => areAuthorsSame(existingAuthor, author));
        if (!existing) {
            list.push(author);
            continue;
        }

        if (!existing.reason && author.reason) {
            existing.reason = author.reason;
        } else if (existing.reason && author.reason && existing.reason !== author.reason) {
            existing.reason = `${existing.reason}\n${author.reason}`;
        }
        existing.dontDisplay = !!existing.dontDisplay && !!author.dontDisplay;
        changed = true;
    }

    return { changed, list };
}

export function swapUserMentionsInReferences(references: Reference[], oldAuthor: Author, newAuthor: Author): boolean {
    // User mention references can only point at Discord accounts
    if (newAuthor.type === AuthorType.Unknown) {
        return false;
    }
    let changed = false;
    for (const reference of references) {
        if (reference.type !== ReferenceType.USER_MENTION || !isSwapTarget(reference.user, oldAuthor)) {
            continue;
        }

        reference.user = makeReplacementAuthor(reference.user, newAuthor);
        changed = true;
    }
    return changed;
}

export function swapAttachmentAuthors<T extends BaseAttachment>(attachments: T[], oldAuthor: Author, newAuthor: Author): boolean {
    let changed = false;
    for (const attachment of attachments) {
        if (!isSwapTarget(attachment.author, oldAuthor)) {
            continue;
        }

        attachment.author = makeReplacementAuthor(attachment.author, newAuthor);
        changed = true;
    }
    return changed;
}

export function swapCommentAuthors(comments: ArchiveComment[], oldAuthor: Author, newAuthor: Author): boolean {
    let changed = false;
    for (const comment of comments) {
        if (isSwapTarget(comment.sender, oldAuthor)) {
            comment.sender = makeReplacementAuthor(comment.sender, newAuthor);
            changed = true;
        }

        if (swapAttachmentAuthors(comment.attachments || [], oldAuthor, newAuthor)) {
            changed = true;
        }
    }
    return changed;
}

export function replaceUserMentionSource(text: string, oldUserId: Snowflake, newUserId: Snowflake): string {
    return text.replace(new RegExp(`<@!?${oldUserId}>`, 'g'), `<@${newUserId}>`);
}

export function swapAuthorReasonMentionSource(authors: Author[], oldUserId: Snowflake, newUserId: Snowflake): boolean {
    let changed = false;
    for (const author of authors) {
        if (!author.reason) {
            continue;
        }

        const updated = replaceUserMentionSource(author.reason, oldUserId, newUserId);
        if (updated === author.reason) {
            continue;
        }

        author.reason = updated;
        changed = true;
    }
    return changed;
}

export function swapSubmissionRecordMentionSource(records: SubmissionRecords, oldUserId: Snowflake, newUserId: Snowflake): boolean {
    let changed = false;

    for (const key of Object.keys(records)) {
        const record = records[key];
        const result = swapSubmissionRecordValueMentionSource(record, oldUserId, newUserId);
        if (!result.changed) {
            continue;
        }

        records[key] = result.record;
        changed = true;
    }

    return changed;
}

function swapSubmissionRecordValueMentionSource(
    record: SubmissionRecord,
    oldUserId: Snowflake,
    newUserId: Snowflake
): { changed: boolean; record: SubmissionRecord } {
    if (typeof record === 'string') {
        const updated = replaceUserMentionSource(record, oldUserId, newUserId);
        return { changed: updated !== record, record: updated };
    }

    let changed = false;
    const updated = record.map(item => {
        if (typeof item === 'string') {
            const newItem = replaceUserMentionSource(item, oldUserId, newUserId);
            if (newItem !== item) {
                changed = true;
            }
            return newItem;
        }

        if (swapNestedListMentionSource(item, oldUserId, newUserId)) {
            changed = true;
        }
        return item;
    });

    return { changed, record: updated };
}

function swapNestedListMentionSource(item: NestedListItem, oldUserId: Snowflake, newUserId: Snowflake): boolean {
    let changed = false;
    const title = replaceUserMentionSource(item.title, oldUserId, newUserId);
    if (title !== item.title) {
        item.title = title;
        changed = true;
    }

    item.items = item.items.map(child => {
        if (typeof child === 'string') {
            const newChild = replaceUserMentionSource(child, oldUserId, newUserId);
            if (newChild !== child) {
                changed = true;
            }
            return newChild;
        }

        if (swapNestedListMentionSource(child, oldUserId, newUserId)) {
            changed = true;
        }
        return child;
    });

    return changed;
}
