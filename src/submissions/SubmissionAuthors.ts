import { reviewStarted, saveReviewChange, titleChange } from "../review/ReviewChange.js";
import { AnyThreadChannel, Snowflake } from "discord.js";
import { refreshDraft } from "./RevisionPosting.js";
import { getDiscordAuthorsFromIDs } from "../utils/AuthorLookup.js";
import { tagReferencesInAcknowledgements } from "../utils/ReferenceUtils.js";
import { extractUserIdsFromText } from "../utils/StringUtils.js";
import type { DiscordAuthor } from "./Author.js";
import type { Submission } from "./Submission.js";
import { SubmissionConfigs } from "./SubmissionConfigs.js";

/**
 * A submission's authors and what shows them: the candidates offered from the starter message, the references in
 * the acknowledgements, and the draft, redrawn when authors or the thread's name change.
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

        await this.submission.refreshDraft();
    }

    public async handleThreadUpdate(oldThread: AnyThreadChannel, newThread: AnyThreadChannel) {
        if (oldThread.name !== newThread.name) await this.rename(oldThread.name, newThread.name, null);
    }

    /** Discord echoes the bot's rename through threadUpdate. Only the first observation updates the draft. */
    public async rename(old: string, name: string, by: Snowflake | null) {
        const config = this.submission.getConfigManager();
        if (config.getConfig(SubmissionConfigs.NAME) === name) return;
        config.setConfig(SubmissionConfigs.NAME, name);
        if (reviewStarted(this.submission)) {
            await saveReviewChange(this.submission, { by, subject: "Title", summary: titleChange(old, name) });
        }
        await this.submission.statusUpdated();
        await this.submission.refreshDraft();
    }

    public async refreshDraft() {
        await refreshDraft(this.submission);
    }
}
