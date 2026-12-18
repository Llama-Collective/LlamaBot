import { Guild, Snowflake, User } from "discord.js";
import fs from "fs/promises";
import type { ArchiveComment } from "../archive/ArchiveComments.js";
import type { ArchiveEntryData } from "../archive/ArchiveEntry.js";
import { RevisionEmbed } from "../embed/RevisionEmbed.js";
import type { GuildHolder } from "../GuildHolder.js";
import { type Author, AuthorType, type DiscordAuthor } from "../submissions/Author.js";
import type { Submission } from "../submissions/Submission.js";
import { SubmissionConfigs } from "../submissions/SubmissionConfigs.js";
import { deepClone } from "../utils/ObjectUtils.js";
import { tagReferencesInAcknowledgements, tagReferencesInSubmissionRecords } from "../utils/ReferenceUtils.js";
import { safeJoinPath } from "../utils/SafePath.js";
import {
    describeSwapAuthorForCommit,
    swapAttachmentAuthors,
    swapAuthorReasonMentionSource,
    swapAuthorsInList,
    swapCommentAuthors,
    swapSubmissionRecordMentionSource,
    swapUserMentionsInReferences,
} from "./AuthorSwap.js";

/** /debug swapuser: replacing one member (or text author) with another across submissions and the archive. */

/** The author to replace for a Discord user: as a member when they are one, else as an outside account. */
export async function swapAuthorFromUser(guild: Guild, user: User): Promise<Author> {
    const member = await guild.members.fetch(user.id).catch(() => null);
    return member ? {
        type: AuthorType.DiscordInGuild,
        id: member.id,
        username: member.user.username,
        displayName: member.displayName,
        iconURL: member.user.displayAvatarURL()
    } : {
        type: AuthorType.DiscordExternal,
        id: user.id,
        username: user.username,
        iconURL: user.displayAvatarURL()
    };
}

/** The author to put in, for a Discord user: they must be a member. Null when they are not. */
export async function swapReplacementFromUser(guild: Guild, user: User): Promise<Author | null> {
    const newMember = await guild.members.fetch(user.id).catch(() => null);
    if (!newMember) {
        return null;
    }
    return {
        type: AuthorType.DiscordInGuild,
        id: newMember.id,
        username: newMember.user.username,
        displayName: newMember.displayName,
        iconURL: newMember.user.displayAvatarURL()
    };
}

export type SwapUserResult = {
    scannedSubmissions: number;
    updatedSubmissions: number;
    archivePostsUpdated: number;
    errors: number;
};

async function loadArchiveComments(commentsFile: string): Promise<ArchiveComment[] | null> {
    try {
        return JSON.parse(await fs.readFile(commentsFile, 'utf-8')) as ArchiveComment[];
    } catch (error: any) {
        if (error?.code !== 'ENOENT') {
            console.error(`Error reading comments file ${commentsFile}:`, error);
        }
        return null;
    }
}

async function swapRevisionAuthors(
    submission: Submission,
    oldAuthor: Author,
    newAuthor: Author,
    mentionIds: { oldUserId: Snowflake; newUserId: Snowflake } | null,
    guildHolder: GuildHolder
): Promise<boolean> {
    let changed = false;
    const revisionManager = submission.getRevisionsManager();
    const revisionRefs = revisionManager.getRevisionsList();
    let thread: Awaited<ReturnType<Submission['getSubmissionChannel']>> | undefined;

    for (const revisionRef of revisionRefs) {
        const revision = await revisionManager.getRevisionById(revisionRef.id);
        if (!revision) {
            continue;
        }

        const recordsChanged = mentionIds ? swapSubmissionRecordMentionSource(revision.records, mentionIds.oldUserId, mentionIds.newUserId) : false;
        const referencesChanged = swapUserMentionsInReferences(revision.references || [], oldAuthor, newAuthor);

        if (!recordsChanged && !referencesChanged) {
            continue;
        }

        if (recordsChanged || referencesChanged) {
            revision.references = await tagReferencesInSubmissionRecords(revision.records, revision.references || [], guildHolder, submission.getId());
        }

        await revisionManager.updateRevision(revision);

        thread ??= await submission.getSubmissionChannel();
        if (thread) {
            const revisionThread = thread;
            const messages = await Promise.all(revision.messageIds.map(async (messageId) => {
                return await revisionThread.messages.fetch(messageId);
            })).catch(() => null);
            if (messages) {
                await RevisionEmbed.editRevisionMessages(messages, submission, revision, revisionRef.isCurrent).catch((error) => {
                    console.error(`Error updating revision messages for revision ${revision.id}:`, error);
                });
            }
        }

        changed = true;
    }

    return changed;
}

/**
 * Replaces oldAuthor with newAuthor in every submission (authors, endorsers, references, images, attachments,
 * revisions) and every archive entry (the same, and its comments), then republishes the changed entries in one
 * commit. Raw <@id> mentions in text are rewritten only when both are Discord accounts. Throws on a failure partway.
 */
export async function swapUser(guildHolder: GuildHolder, oldAuthor: Author, newAuthor: Author): Promise<SwapUserResult> {
    // Raw <@id> mention text can only be rewritten when both sides are Discord accounts.
    const oldUserId = oldAuthor.type !== AuthorType.Unknown ? oldAuthor.id : null;
    const newUserId = newAuthor.type !== AuthorType.Unknown ? newAuthor.id : null;
    const mentionIds = oldUserId && newUserId ? { oldUserId, newUserId } : null;
    const oldCommitLabel = describeSwapAuthorForCommit(oldAuthor);
    const newCommitLabel = describeSwapAuthorForCommit(newAuthor);

    const submissionsManager = guildHolder.getSubmissionsManager();
    const submissionIds = await submissionsManager.getSubmissionsList();
    const result: SwapUserResult = { scannedSubmissions: 0, updatedSubmissions: 0, archivePostsUpdated: 0, errors: 0 };

    for (const submissionId of submissionIds) {
        result.scannedSubmissions++;
        const submission = await submissionsManager.getSubmission(submissionId);
        if (!submission) {
            result.errors++;
            continue;
        }

        const config = submission.getConfigManager();
        let changed = false;

        let authors = config.getConfig(SubmissionConfigs.AUTHORS);
        if (authors) {
            let authorsChanged = false;
            const authorReferences = config.getConfig(SubmissionConfigs.AUTHORS_REFERENCES);
            const swapped = swapAuthorsInList(authors, oldAuthor, newAuthor);
            if (swapped.changed) {
                authors = swapped.list;
                authorsChanged = true;
            }

            if (mentionIds && swapAuthorReasonMentionSource(authors, mentionIds.oldUserId, mentionIds.newUserId)) {
                authorsChanged = true;
            }

            const authorReferencesChanged = swapUserMentionsInReferences(authorReferences, oldAuthor, newAuthor);

            if (authorsChanged || authorReferencesChanged) {
                config.setConfig(SubmissionConfigs.AUTHORS, authors);
                config.setConfig(
                    SubmissionConfigs.AUTHORS_REFERENCES,
                    await tagReferencesInAcknowledgements(authors, authorReferences, guildHolder, submission.getId())
                );
                changed = true;
            }
        }

        const endorsers = config.getConfig(SubmissionConfigs.ENDORSERS);
        // Submission endorsers must be Discord accounts
        const swappedEndorsers = newAuthor.type !== AuthorType.Unknown ? swapAuthorsInList(endorsers, oldAuthor, newAuthor) : { changed: false, list: endorsers };
        if (swappedEndorsers.changed) {
            config.setConfig(SubmissionConfigs.ENDORSERS, swappedEndorsers.list as DiscordAuthor[]);
            changed = true;
        }

        if (!authors && swapUserMentionsInReferences(config.getConfig(SubmissionConfigs.AUTHORS_REFERENCES), oldAuthor, newAuthor)) {
            const authorReferences = config.getConfig(SubmissionConfigs.AUTHORS_REFERENCES);
            config.setConfig(SubmissionConfigs.AUTHORS_REFERENCES, authorReferences);
            changed = true;
        }

        const images = config.getConfig(SubmissionConfigs.IMAGES);
        if (images && swapAttachmentAuthors(images, oldAuthor, newAuthor)) {
            config.setConfig(SubmissionConfigs.IMAGES, images);
            changed = true;
        }

        const attachments = config.getConfig(SubmissionConfigs.ATTACHMENTS);
        if (attachments && swapAttachmentAuthors(attachments, oldAuthor, newAuthor)) {
            config.setConfig(SubmissionConfigs.ATTACHMENTS, attachments);
            changed = true;
        }

        if (await swapRevisionAuthors(submission, oldAuthor, newAuthor, mentionIds, guildHolder)) {
            changed = true;
        }

        if (!changed) {
            continue;
        }

        await submission.statusUpdated();
        await submission.save();
        result.updatedSubmissions++;
    }

    const repositoryManager = guildHolder.getRepositoryManager();
    await repositoryManager.withRepoLock(async () => {
        const archiveOnlyUpdates: {
            data: ArchiveEntryData;
            forumId: Snowflake;
            comments: ArchiveComment[] | null;
            commentsFile: string;
            commentsChanged: boolean;
        }[] = [];
        await repositoryManager.iterateAllEntries(async (entry) => {
            const data = deepClone(entry.getData());

            let changed = false;
            const swappedAuthors = swapAuthorsInList(data.authors || [], oldAuthor, newAuthor);
            if (swappedAuthors.changed) {
                data.authors = swappedAuthors.list;
                changed = true;
            }

            const authorReasonChanged = mentionIds ? swapAuthorReasonMentionSource(data.authors || [], mentionIds.oldUserId, mentionIds.newUserId) : false;
            const authorReferencesChanged = swapUserMentionsInReferences(data.author_references || [], oldAuthor, newAuthor);
            if (authorReasonChanged || authorReferencesChanged) {
                data.author_references = await tagReferencesInAcknowledgements(data.authors || [], data.author_references || [], guildHolder, data.id);
                changed = true;
            }

            const swappedEndorsers = swapAuthorsInList(data.endorsers || [], oldAuthor, newAuthor);
            if (swappedEndorsers.changed) {
                data.endorsers = swappedEndorsers.list;
                changed = true;
            }

            const recordSourceChanged = mentionIds ? swapSubmissionRecordMentionSource(data.records || {}, mentionIds.oldUserId, mentionIds.newUserId) : false;
            const referencesChanged = swapUserMentionsInReferences(data.references || [], oldAuthor, newAuthor);
            if (recordSourceChanged || referencesChanged) {
                data.references = await tagReferencesInSubmissionRecords(data.records, data.references || [], guildHolder, data.id);
                changed = true;
            }

            if (swapAttachmentAuthors(data.images || [], oldAuthor, newAuthor)) {
                changed = true;
            }

            if (swapAttachmentAuthors(data.attachments || [], oldAuthor, newAuthor)) {
                changed = true;
            }

            const commentsFile = safeJoinPath(entry.getFolderPath(), 'comments.json');
            const comments = await loadArchiveComments(commentsFile);
            const commentsChanged = comments ? swapCommentAuthors(comments, oldAuthor, newAuthor) : false;
            changed = changed || commentsChanged;

            if (!changed) {
                return;
            }

            if (!data.post?.forumId) {
                result.errors++;
                return;
            }

            data.updatedAt = Date.now();
            archiveOnlyUpdates.push({ data, forumId: data.post.forumId, comments, commentsFile, commentsChanged });
        });

        for (const update of archiveOnlyUpdates) {
            if (update.commentsChanged && update.comments) {
                await fs.writeFile(update.commentsFile, JSON.stringify(update.comments, null, 2), 'utf-8');
                await repositoryManager.add(update.commentsFile);
            }
            const updated = await repositoryManager.addOrUpdateEntryFromData(
                update.data,
                update.forumId,
                {},
                async () => { }
            );
            const submission = await submissionsManager.getSubmission(update.data.id);
            if (submission) {
                repositoryManager.updateSubmissionFromEntryData(submission, updated.newEntryData);
                await submission.save();
            }
            result.archivePostsUpdated++;
        }

        if (result.archivePostsUpdated > 0) {
            await repositoryManager.buildPersistentIndexAndEmbeddings();
            await repositoryManager.commit(`Swap member ${oldCommitLabel} to ${newCommitLabel}`);
            await repositoryManager.push().catch((e: any) => {
                console.error('Error pushing swapuser archive-only changes:', e.message || e);
            });
        }
    });

    return result;
}
