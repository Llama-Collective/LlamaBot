import { Collection, GuildMember, Snowflake, SnowflakeUtil } from "discord.js";
import fs from "fs/promises";
import type { GuildHolder } from "../GuildHolder.js";
import { AuthorType, type DiscordAuthor } from "../submissions/Author.js";
import { SubmissionConfigs } from "../submissions/SubmissionConfigs.js";
import { getAuthorKey, getAuthorName } from "../utils/AuthorUtils.js";
import { safeJoinPath } from "../utils/SafePath.js";
import { toCsv } from "./Csv.js";

/** The /debug exports: members (JSON), archive authors (CSV) and submissions (CSV). */

/** Every member's username, roles (without @everyone) and join date, as the JSON file holds them. */
export function memberStats(guildId: Snowflake, members: Collection<Snowflake, GuildMember>) {
    return members.map(member => ({
        username: member.user.username,
        roles: member.roles.cache
            .filter(role => role.id !== guildId)
            .map(role => role.name),
        joinedAt: member.joinedAt ? member.joinedAt.toISOString() : null,
    }));
}

/** Whether the archive has any channel configured. */
export async function hasArchiveChannels(guildHolder: GuildHolder): Promise<boolean> {
    return (await guildHolder.getRepositoryManager().getChannelReferences()).length > 0;
}

/** Every Discord author of an archived post, with the titles of their posts, sorted by name. Throws when the scan fails. */
/** `posts`: the archived posts that name at least one of the reported authors. */
export async function archiveAuthorsReport(guildHolder: GuildHolder): Promise<{ csv: string; authors: number; posts: number; postsScanned: number }> {
    const repositoryManager = guildHolder.getRepositoryManager();

    type AuthorPosts = { author: DiscordAuthor; posts: Map<string, string> };

    const authorMap = new Map<string, AuthorPosts>();
    let postsScanned = 0;

    await repositoryManager.iterateAllEntries(async (entry, entryRef) => {
        const data = entry.getData();
        postsScanned++;

        const postCode = data.code || entryRef.code;
        const postTitle = data.name || postCode;
        const authors = data.authors || [];

        for (const author of authors) {
            if (author.type === AuthorType.Unknown) {
                continue;
            }

            const key = getAuthorKey(author);
            const existing = authorMap.get(key);
            if (existing) {
                if (!existing.posts.has(postCode)) {
                    existing.posts.set(postCode, postTitle);
                }
            } else {
                const posts = new Map<string, string>();
                posts.set(postCode, postTitle);
                authorMap.set(key, { author, posts });
            }
        }
    });

    const report = Array.from(authorMap.values())
        .map(({ author, posts }) => {
            const postList = Array.from(posts.values()).sort((a, b) => a.localeCompare(b));
            return {
                name: getAuthorName(author),
                type: author.type,
                posts: postList
            };
        });

    // sort by name
    report.sort((a, b) => a.name.localeCompare(b.name));

    const csv = toCsv('Username,Status,Archived Posts', report.map(item => [item.name, item.type, item.posts.join(' | ')]));
    const posts = new Set<string>();
    for (const { posts: codes } of authorMap.values()) for (const code of codes.keys()) posts.add(code);
    return { csv, authors: report.length, posts: posts.size, postsScanned };
}

/** Every submission (creation date, last save, status, name, authors), oldest first, and how many could not be loaded. */
export async function submissionsReport(guildHolder: GuildHolder): Promise<{ csv: string; rows: number; errors: number }> {
    const submissionsManager = guildHolder.getSubmissionsManager();
    const submissionIds = await submissionsManager.getSubmissionsList();

    type SubmissionRow = {
        created: number;
        updated: number | null;
        status: string;
        name: string;
        authors: string;
    };

    const rows: SubmissionRow[] = [];
    let errors = 0;

    for (const submissionId of submissionIds) {
        const submission = await submissionsManager.getSubmission(submissionId);
        if (!submission) {
            errors++;
            continue;
        }

        const config = submission.getConfigManager();
        const status = config.getConfig(SubmissionConfigs.STATUS);
        const name = config.getConfig(SubmissionConfigs.NAME) || '';
        const authors = config.getConfig(SubmissionConfigs.AUTHORS) || [];
        const authorsString = authors.map(author => getAuthorName(author)).join(' | ');

        // Creation date is derived from the submission thread's snowflake ID.
        const created = Number(SnowflakeUtil.timestampFrom(submissionId));

        // Latest update date is the last time submission.json was written to disk.
        const configPath = safeJoinPath(submission.getFolderPath(), 'submission.json');
        const stats = await fs.stat(configPath).catch(() => null);
        const updated = stats ? stats.mtimeMs : null;

        rows.push({ created, updated, status, name, authors: authorsString });
    }

    // Order by creation date, oldest first.
    rows.sort((a, b) => a.created - b.created);

    const formatDate = (ts: number | null) => (ts ? new Date(ts).toISOString() : '');

    const csv = toCsv('Creation Date,Latest Update Date,Status,Name,Authors', rows.map(row => [
        formatDate(row.created),
        formatDate(row.updated),
        row.status,
        row.name,
        row.authors,
    ]));
    return { csv, rows: rows.length, errors };
}
