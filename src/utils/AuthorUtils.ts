import type { Message } from 'discord.js'
import { AuthorType, type AllAuthorPropertiesAccessor, type Author, type DiscordAuthor } from '../submissions/Author.js'
import { escapeDiscordString } from './StringUtils.js'

/** Authors as stored: kinds, keys, comparison and display. Looking authors up on Discord is in AuthorLookup.ts. */

export function isDiscordAuthor(author: Author): author is DiscordAuthor {
    return author.type === AuthorType.DiscordInGuild || author.type === AuthorType.DiscordLeftGuild || author.type === AuthorType.DiscordExternal || author.type === AuthorType.DiscordDeleted;
}

/** Explicit credit on this submission. Thread ownership and staff permissions are separate. */
export function isCreditedAuthor(authors: readonly Author[] | null, userId: string): boolean {
    // Keep the original permission rule for older Discord author types such as discord-in-server.
    return !!userId && !!authors?.some(author => author.type !== AuthorType.Unknown && !author.dontDisplay && author.id === userId);
}

export function getAuthorsString(authors: Author[] | null): string {
    if (!authors || authors.length === 0) {
        return 'No authors';
    }
    return authors.map(author => {
        if (author.type === AuthorType.DiscordInGuild) {
            // return `<@${author.id}>`;
            // Because of https://support.discord.com/hc/en-us/community/posts/22954438916375--Suggestion-Make-mentions-of-user-IDs-visible-again-Now-they-just-show-unknown-user
            // we must show the username as well or else it will just show unknown user which is not helpful at all
            return `${author.url ? `[${escapeDiscordString(author.displayName)}](${author.url})` : escapeDiscordString(author.displayName)} (<@${author.id}>)`;
        } else if (author.type === AuthorType.DiscordLeftGuild) {
            return `${author.url ? `[${escapeDiscordString(author.displayName)}](${author.url})` : escapeDiscordString(author.displayName)} (<@${author.id}>)`;
        } else if (author.type === AuthorType.DiscordExternal) {
            return `${author.url ? `[${escapeDiscordString(author.username)}](${author.url})` : escapeDiscordString(author.username)} (<@${author.id}>)`;
        } else if (author.type === AuthorType.DiscordDeleted) {
            // check if username is deleted_user_*
            if (author.username.startsWith('deleted_user_')) {
                // then just return "Deleted User (<@id>)"
                return `${author.url ? `[Deleted User](${author.url})` : 'Deleted User'} (<@${author.id}>)`;
            } else {
                return `${author.url ? `[${escapeDiscordString(author.displayName || author.username)}](${author.url})` : escapeDiscordString(author.displayName || author.username)} (<@${author.id}>)`;
            }
        } else if (author.url) {
            return `[${escapeDiscordString(author.username)}](${author.url})`;
        } else {
            return escapeDiscordString(author.username);
        }
    }).join(', ');
}

export function getAuthorName(author: Author): string {
    if (author.type === AuthorType.DiscordInGuild || author.type === AuthorType.DiscordLeftGuild) {
        return author.displayName;
    } else {
        return author.username;
    }
}

export function getAuthorIconURL(author: Author): string | undefined {
    return (author as AllAuthorPropertiesAccessor).iconURL;
}

export function getAuthorKey(author: Author): string {
    if (author.type === AuthorType.Unknown) {
        return `unknown:${author.username}`;
    } else {
        return `discord:${author.id}`;
    }
}

export function areAuthorsSame(
    author1: Author | null,
    author2: Author | null,
): boolean {
    if (!author1 && !author2) return true; // Both are null
    if (!author1 || !author2) return false; // One is null, the other is not
    return getAuthorKey(author1) === getAuthorKey(author2);
}

export function areAuthorsSameStrict(
    author1: Author | null,
    author2: Author | null,
): boolean {
    if (!author1 && !author2) return true; // Both are null
    if (!author1 || !author2) return false; // One is null, the other is not

    const fullAccess1 = author1 as AllAuthorPropertiesAccessor;
    const fullAccess2 = author2 as AllAuthorPropertiesAccessor;

    return fullAccess1.type === fullAccess2.type &&
        fullAccess1.id === fullAccess2.id &&
        fullAccess1.username === fullAccess2.username &&
        fullAccess1.displayName === fullAccess2.displayName &&
        fullAccess1.iconURL === fullAccess2.iconURL;
}

export function getMessageAuthor(message: Message): DiscordAuthor {
    if (message.member) {
        return {
            type: AuthorType.DiscordInGuild,
            id: message.author.id,
            username: message.author.username,
            displayName: message.member.displayName,
            iconURL: message.author.displayAvatarURL(),
        };
    } else {
        return {
            type: AuthorType.DiscordExternal,
            id: message.author.id,
            username: message.author.username,
            iconURL: message.author.displayAvatarURL(),
        };
    }
}
