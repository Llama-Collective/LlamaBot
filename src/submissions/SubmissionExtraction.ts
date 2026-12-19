import { Job, JobStopped, currentJob } from "../staff/Jobs.js";
import { suggestTestWithCrea } from "../crea/CreaSuggestion.js";
import { saveDraft } from "./RevisionPosting.js";
import { LLMRequest } from "../llm/LLMRequest.js";
import type { LLMResponseFuture } from "../llm/LLMResponseFuture.js";
import { LLMResponseStatus } from "../llm/LLMResponseStatus.js";
import { ExtractionPrompt } from "../llm/prompts/ExtractionPrompt.js";
import { tagReferencesInSubmissionRecords } from "../utils/ReferenceUtils.js";
import { Revision, RevisionType } from "./Revision.js";
import type { Submission } from "./Submission.js";
import { SubmissionConfigs } from "./SubmissionConfigs.js";
import { hasRequiredSettings } from "./SubmissionRules.js";
import type { SubmissionRecords } from "../utils/MarkdownUtils.js";

/**
 * A submission's first draft: the AI extracts the post from the thread's starter message while the author fills in
 * the settings, and once both are done (checkReview) the draft is posted in the thread.
 */
export class SubmissionExtraction {
    private extractionResults?: LLMResponseFuture;
    private reviewLocked: boolean = false;

    constructor(private readonly submission: Submission) { }

    /** Whether an extraction is running (the submission may not be dropped meanwhile). */
    public isInProgress(): boolean {
        return !!this.extractionResults && this.extractionResults.getStatus() === LLMResponseStatus.InProgress;
    }

    public async checkLLMExtraction() {
        const submission = this.submission;
        if (submission.getConfigManager().getConfig(SubmissionConfigs.CONVERSATION)) return;
        // If we already have extraction results, no need to check again
        if (this.extractionResults) {
            return;
        }

        if (submission.getRevisionsManager().getCurrentRevision()) {
            return;
        }

        const channel = await submission.getSubmissionChannel();
        if (!channel) {
            return;
        }

        const message = await channel.fetchStarterMessage().catch(() => null);
        if (!message) {
            return;
        }

        // If we already have extraction results, no need to check again
        if (this.extractionResults) {
            return;
        }

        if (submission.getRevisionsManager().getCurrentRevision()) {
            return;
        }

        try {
            const prompt = new ExtractionPrompt(message.content)
            const request = new LLMRequest(1, prompt, submission.getGuildHolder().getSchema(),
                new Job(submission.getGuildHolder(), { kind: "First draft", channel: submission.getId() }));
            this.extractionResults = submission.getGuildHolder().getBot().llmQueue.addRequest(request);
            await this.extractionResults.getResponse();
        } catch (error: any) {
            if (error instanceof JobStopped) return;
            console.error('Error getting LLM response:', error.message);
        }

        submission.checkReview();
    }

    /**
     * Forces a fresh LLM extraction of the starter message, and replaces only the draft that was open when requested.
     */
    public async forceLLMExtraction(): Promise<void> {
        const submission = this.submission;
        const base = submission.getRevisionsManager().getCurrentRevision()?.id ?? null;
        if (this.isInProgress()) {
            throw new Error('An extraction is already in progress.');
        }

        const channel = await this.submission.getSubmissionChannel();
        if (!channel) {
            throw new Error('Submission channel not found');
        }

        const message = await channel.fetchStarterMessage().catch(() => null);
        if (!message) {
            throw new Error('Starter message not found');
        }

        const prompt = new ExtractionPrompt(message.content);
        const parent = currentJob(submission.getGuildHolder());
        const request = new LLMRequest(1, prompt, submission.getGuildHolder().getSchema(),
            parent ?? new Job(submission.getGuildHolder(), { kind: "Re-extract draft", channel: submission.getId() }), !parent);
        this.extractionResults = this.submission.getGuildHolder().getBot().llmQueue.addRequest(request);
        const response = await this.extractionResults.getResponse();
        const parentRevision = base ? await submission.getRevisionsManager().getRevisionById(base) : null;
        const revision: Revision = {
            id: '',
            messageIds: [],
            type: RevisionType.LLM,
            parentRevision: base,
            timestamp: Date.now(),
            records: response.result,
            styles: {},
            references: []
        };

        revision.references = await tagReferencesInSubmissionRecords(
            revision.records,
            parentRevision?.references || [],
            submission.getGuildHolder(),
            submission.getId()
        ).catch(e => {
            console.error("Failed to tag references:", e);
            return [];
        });

        const save = async () => {
            await saveDraft(submission, revision, { by: null, source: "extraction" });
            await submission.statusUpdated();
        };
        if (parent) await parent.commit(save);
        else await save();
    }

    /** A requested conversation draft starts immediately. The normal checklist still gates endorsement and publication. */
    public async postFirstDraft(records: SubmissionRecords): Promise<void> {
        const submission = this.submission;
        if (submission.getRevisionsManager().getCurrentRevision()) return;
        const references = await tagReferencesInSubmissionRecords(records, [], submission.getGuildHolder(), submission.getId()).catch(() => []);
        await saveDraft(submission, {
            type: RevisionType.Initial, parentRevision: null, timestamp: Date.now(), records, references, styles: {},
        }, { by: null, source: "extraction", summary: "drafted from a conversation" });
        await submission.statusUpdated();
        await suggestTestWithCrea(submission);
    }

    /** Posts the first draft once the settings are complete and the extraction has finished (or failed). */
    public async checkReview() {
        const submission = this.submission;
        const config = submission.getConfigManager();
        if (!hasRequiredSettings({
            authors: config.getConfig(SubmissionConfigs.AUTHORS),
            archiveChannelId: config.getConfig(SubmissionConfigs.ARCHIVE_CHANNEL_ID),
            tags: config.getConfig(SubmissionConfigs.TAGS),
            images: config.getConfig(SubmissionConfigs.IMAGES),
            attachments: config.getConfig(SubmissionConfigs.ATTACHMENTS),
        })) {
            // If any of the required fields are missing, we cannot proceed
            return;
        }

        if (submission.getRevisionsManager().getCurrentRevision()) {
            return;
        }

        if (this.extractionResults?.getStatus() === LLMResponseStatus.Cancelled) return;
        if (this.isInProgress()) {
            // send typing indicator
            const channel = await submission.getSubmissionChannel();
            if (channel && channel.isSendable()) {
                channel.sendTyping().catch(() => { });
            }
            return; // Wait for extraction to complete
        }

        if (this.reviewLocked) {
            return; // Prevent multiple submissions
        }

        this.reviewLocked = true; // Lock the review process to prevent multiple submissions
        let firstDraft = false;
        try {
            const initialRevision = await this.getInitialRevision();

            const channel = await submission.getSubmissionChannel();
            if (!channel) {
                throw new Error('Submission channel not found');
            }
            if (!channel.isSendable()) throw new Error('Cannot send messages in this submission channel.');
            await saveDraft(submission, initialRevision, { by: null, source: "extraction", summary: "first draft" });
            firstDraft = true;
        } catch (error) {
            console.error('Error creating first draft:', error);
        }
        this.reviewLocked = false; // Unlock the review process
        await submission.statusUpdated(); // Update the status of the submission
        // Last, so it sits under the draft and the status messages.
        if (firstDraft) await suggestTestWithCrea(submission);
    }

    /** The first draft: the extraction's result, or the starter message with a note when extraction failed. */
    private async getInitialRevision(): Promise<Revision> {

        if (this.extractionResults && this.extractionResults.getStatus() === LLMResponseStatus.Success) {

            const response = this.extractionResults.getResponseNow();
            if (!response) {
                throw new Error('No response from LLM extraction');
            }

            const revision: Revision = {
                id: '',
                messageIds: [],
                type: RevisionType.Initial,
                parentRevision: null,
                timestamp: Date.now(),
                records: response.result,
                styles: {},
                references: []
            }

            revision.references = await tagReferencesInSubmissionRecords(revision.records, revision.references, this.submission.getGuildHolder(), this.submission.getId()).catch(e => {
                console.error("Failed to tag references:", e)
                return [];
            });

            return revision;
        } else {
            // If extraction results are not available, we create a default revision
            // get initial message from the submission thread
            const channel = await this.submission.getSubmissionChannel();
            if (!channel) {
                throw new Error('Submission channel not found');
            }

            const message = await channel.fetchStarterMessage().catch(() => null);
            if (!message) {
                throw new Error('Starter message not found');
            }

            const revision: Revision = {
                id: '',
                messageIds: [],
                type: RevisionType.Initial,
                parentRevision: null,
                timestamp: Date.now(),
                records: {
                    error: 'LLM extraction failed! Please revise the submission manually.\n\n' + message.content
                },
                styles: {},
                references: []
            }
            return revision;
        }
    }
}
