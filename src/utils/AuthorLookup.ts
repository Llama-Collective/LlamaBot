import type { Snowflake } from 'discord.js'
import type { GuildHolder } from '../GuildHolder.js'
import { AuthorType, type Author, type DiscordAuthor } from '../submissions/Author.js'

/** Authors read from Discord: members of the guild, other users, and the kind a stored author now has. */

export async function getDiscordAuthorsFromIDs(guildHolder: GuildHolder, ids: Snowflake[]): Promise<DiscordAuthor[]> {
    const authors: DiscordAuthor[] = [];
    for (const id of ids) {
        const member = await guildHolder.getGuild().members.fetch(id).catch(() => null);
        if (member) {
            authors.push({
                type: AuthorType.DiscordInGuild,
                id: id,
                username: member.user.username,
                displayName: member.displayName,
                iconURL: member.user.displayAvatarURL()
            });
            continue;
        }

        const user = await guildHolder.getBot().client.users.fetch(id).catch(() => null);
        if (user) {
            authors.push({
                type: AuthorType.DiscordExternal,
                id: id,
                username: user.username,
                iconURL: user.displayAvatarURL()
            });
        }
    }
    return authors;
}

export async function reclassifyAuthors<T extends (DiscordAuthor | Author)>(guildHolder: GuildHolder, list: T[]): Promise<T[]> {
    return Promise.all(list.map(async author => {
        const newAuthor: T = { ...author };
        if (author.type === AuthorType.Unknown) {
            // keep as is
            return newAuthor;
        }

        const member = await guildHolder.getGuild().members.fetch(author.id).catch(() => null);
        if (member) { // is a member of the guild
            newAuthor.type = AuthorType.DiscordInGuild;
            if (newAuthor.type === AuthorType.DiscordInGuild) { // to avoid casting
                newAuthor.displayName = member.displayName;
                newAuthor.username = member.user.username;
                newAuthor.iconURL = member.user.displayAvatarURL();
            }
        } else {
            const user = await guildHolder.getBot().client.users.fetch(author.id).catch(() => null);
            if (user && !user.username.startsWith("deleted_user_")) { // is a user but not a member of the guild
                if (newAuthor.type === AuthorType.DiscordInGuild) {
                    // just change type
                    newAuthor.type = AuthorType.DiscordLeftGuild;
                } else {
                    newAuthor.type = AuthorType.DiscordExternal;
                    if (newAuthor.type === AuthorType.DiscordExternal) { // to avoid casting
                        newAuthor.username = user.username;
                        newAuthor.iconURL = user.displayAvatarURL();
                    }
                }
            } else {
                newAuthor.type = AuthorType.DiscordDeleted;
            }
        }
        return newAuthor;
    }));
}

export async function getAuthorFromIdentifier(guildHolder: GuildHolder, identifier: string): Promise<DiscordAuthor | null> {
    // check if identifier is a valid Discord ID
    const isId = /^\d{17,19}$/.test(identifier) || (identifier.startsWith('<@') && identifier.endsWith('>'));
    if (isId) {
        const userId = identifier.replace(/<@!?/, '').replace(/>/, '');
        const user = await guildHolder.getGuild().members.fetch(userId).catch(() => null);
        if (user) {
            return {
                type: AuthorType.DiscordInGuild,
                id: user.id,
                username: user.user.username,
                displayName: user.displayName,
                iconURL: user.user.displayAvatarURL(),
            }
        } else {
            // try to fetch the user from the client
            const user = await guildHolder.getBot().client.users.fetch(userId).catch(() => null);
            if (user) {
                return {
                    type: AuthorType.DiscordExternal,
                    id: user.id,
                    username: user.username,
                    iconURL: user.displayAvatarURL(),
                }
            }
        }
    }
    return null;
}
