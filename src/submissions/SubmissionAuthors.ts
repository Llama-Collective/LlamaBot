import { AnyThreadChannel, Snowflake } from "discord.js";
import { RevisionEmbed } from "../embed/RevisionEmbed.js";
import { getDiscordAuthorsFromIDs } from "../utils/AuthorLookup.js";
import { tagReferencesInAcknowledgements } from "../utils/ReferenceUtils.js";
import { extractUserIdsFromText } from "../utils/StringUtils.js";
import type { DiscordAuthor } from "./Author.js";
import type { Submission } from "./Submission.js";
import { SubmissionConfigs } from "./SubmissionConfigs.js";

/**
 * A submission's authors and what shows them: the candidates offered from the starter message, the references in
 * the acknowledgements, and the current revision's messages, redrawn when authors or the thread's name change.
 */
export class SubmissionAuthors {
    /** Set while the acknowledgements are being tagged (the submission may not be dropped meanwhile). */
    public tagging: boolean = false;

    constructor(private readonly submission: Submission) { }

    /** The users mentioned in the starter message (at most 25), or the thread's owner when it mentions none. */
    public async getPotentialAuthorsFromMessageContent(): Promise<DiscordAuthor[]> {
        const source = this.submission.getConfigManager().getConfig(SubmissionConfigs.CONVERSATION);
        if (source) return getDiscordAuthorsFromIDs(this.submission.getGuildHolder(), source.candidates);
        const channel = await this.submission.getSubmissionChannel(true);
        if (!channel) {
            throw new Error('Submission channel not found');
        }

        const message = await channel.fetchStarterMessage().catch(() => null);
        let authorCandidates: Snowflake[] = [];
        if (message && message.content) {
            const users = extractUserIdsFromText(message.content);
            for (const userId of users) {

                if (authorCandidates.includes(userId)) {
                    continue; // Skip if user is already in the list
                }

                if (authorCandidates.length >= 25) {
                    break; // Limit to 25 authors
                }

                authorCandidates.push(userId);
            }
        }

        if (authorCandidates.length === 0) { // add the owner as author if no authors found
            authorCandidates.push(channel.ownerId);
        }

        // limit to 25 authors just in case
        if (authorCandidates.length > 25) {
            authorCandidates = authorCandidates.slice(0, 25);
        }

        return await getDiscordAuthorsFromIDs(this.submission.getGuildHolder(), authorCandidates);
    }

    public async onAuthorsUpdated() {
        const config = this.submission.getConfigManager();
        this.tagging = true;
        const authors = config.getConfig(SubmissionConfigs.AUTHORS) || [];
        const old = config.getConfig(SubmissionConfigs.AUTHORS_REFERENCES);

        const newRefs = await tagReferencesInAcknowledgements(authors, old, this.submission.getGuildHolder(), this.submission.getId()).catch(e => {
            console.error("Failed to tag references in acknowledgements:", e)
            return [];
        });

        config.setConfig(SubmissionConfigs.AUTHORS_REFERENCES, newRefs);

        this.tagging = false;

        await this.submission.updateRevisions();
    }

    public async handleThreadUpdate(oldThread: AnyThreadChannel, newThread: AnyThreadChannel) {
        // check if name changed
        if (oldThread.name !== newThread.name) {
            this.submission.getConfigManager().setConfig(SubmissionConfigs.NAME, newThread.name);

            const channel = await this.submission.getSubmissionChannel();
            if (!channel) {
                return; // No channel found, cannot update thread name
            }

            // update status
            await this.submission.statusUpdated();
            // update revisions
            await this.submission.updateRevisions();
        }

    }

    /** Redraws the current revision's messages (they show the name and the authors). */
    public async updateRevisions() {
        const submission = this.submission;
        const thread = await submission.getSubmissionChannel();
        if (!thread) {
            return; // No channel found, cannot update revisions
        }
        const revisions = submission.getRevisionsManager().getRevisionsList();
        for (const revisionRef of revisions) {
            if (!revisionRef.isCurrent) {
                continue; // Only update current revision
            }

            const revision = await submission.getRevisionsManager().getRevisionById(revisionRef.id);
            if (!revision) {
                continue; // Skip if revision not found
            }

            // Update the revision message with the new thread name
            const messages = await Promise.all(revision.messageIds.map(async (messageId) => {
                return await thread.messages.fetch(messageId);
            })).catch(() => null);
            if (!messages) {
                console.warn(`Messages for revision ${revision.id} not found in thread ${thread.id}`);
                continue;
            }
            await RevisionEmbed.editRevisionMessages(messages, submission, revision, revisionRef.isCurrent).catch((error) => {
                console.error(`Error updating revision messages for revision ${revision.id}:`, error);
            });
        }
    }
}
