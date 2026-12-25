import { createHash } from "node:crypto";
import { AuthorType, type Author, type DiscordAuthor } from "../submissions/Author.js";
import { getAuthorKey } from "../utils/AuthorUtils.js";
import { requireLimit, SELECT_OPTIONS } from "../ui/DiscordLimits.js";

/** Existing short keys keep their IDs. Long keys must not collide just because two names share a prefix. */
export function authorControl(author: Author): string {
    const key = getAuthorKey(author);
    return key.length <= 50 && !key.includes("|") ? key : "author:" + createHash("sha256").update(key).digest("base64url");
}

export function authorIndex(authors: readonly Author[], token: string): number {
    if (!token) return -1;
    const matches = authors.flatMap((author, index) =>
        authorControl(author) === token || getAuthorKey(author).slice(0, 50) === token ? [index] : []
    );
    requireLimit(
        matches.length <= 1,
        "This old button matches more than one author. Reopen Edit authors and choose the person again."
    );
    return matches[0] ?? -1;
}

export function extraAuthor(author: Author): boolean {
    return author.type === AuthorType.Unknown || author.type === AuthorType.DiscordDeleted;
}

export function authorPage(authors: readonly Author[], requested = 0) {
    const byKey = new Map(authors.map((author) => [authorControl(author), author]));
    const unique = [...byKey.values()];
    const users = unique.filter((author): author is DiscordAuthor => !extraAuthor(author));
    const extra = unique.filter(extraAuthor);
    const pages = Math.max(1, Math.ceil(Math.max(users.length, extra.length) / SELECT_OPTIONS));
    const page = Math.max(0, Math.min(requested, pages - 1));
    const start = page * SELECT_OPTIONS;
    return { users: users.slice(start, start + SELECT_OPTIONS), extra: extra.slice(start, start + SELECT_OPTIONS), page, pages };
}

/** A previously sent menu used the username alone. Ambiguous or stale choices cannot change the list. */
export function removedExtraAuthors(authors: readonly Author[], offered: readonly string[], kept: readonly string[]): Author[] {
    const extra = authors.filter(extraAuthor);
    requireLimit(
        kept.every((key) => offered.includes(key)),
        "These authors have changed. Reopen the author picker."
    );
    const removed: Author[] = [];
    for (const key of offered) {
        const matches = extra.filter((person) => authorControl(person) === key || (person.username || "unknown-author") === key);
        requireLimit(matches.length === 1, "This choice no longer identifies one author. Reopen the author picker.");
        if (!kept.includes(key)) removed.push(matches[0]);
    }
    return removed;
}
