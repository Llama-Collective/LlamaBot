import type { RevisionMeta } from "../submissions/RevisionPosting.js";
import { reviewSummary } from "./DraftSummary.js";
import { refineDraftNotice } from "../review/ReviewChange.js";
import { z } from "zod";
import { isFeatureOn } from "../features/Features.js";
import { RevisionType, type Revision } from "../submissions/Revision.js";
import type { Submission } from "../submissions/Submission.js";
import { onRevisionPosted } from "../submissions/SubmissionHooks.js";
import { runAgent } from "./Agent.js";
import { isTrivialChange, sectionsForModel, validateEditAnswer } from "./AgentRules.js";
import { schemaForModel, SECTION_SCHEMA } from "./EditJob.js";
import { onFreshSubmission } from "./PendingStore.js";

/** One budgeted call proofreads the draft and summarises the public edit. Nothing from an old draft is persisted. */
const ANSWER = z.object({
    summary: z
        .string()
        .describe(
            "A concrete past-tense change in at most 18 words, starting with a lower-case verb, or empty when no comparison was provided."
        ),
    fixes: z
        .array(SECTION_SCHEMA)
        .describe(
            "Only sections with spelling, typo, capitalisation, punctuation, whitespace or Markdown formatting mistakes, each given whole with those mistakes fixed and every word otherwise unchanged. Empty when there is nothing to fix."
        ),
});

const INSTRUCTIONS = `You look after one post of a Minecraft technical archive after it was edited.
When changed_sections is present, read the before and after excerpts. Write one short line telling a reviewer what specifically changed, for example "clarified where the output chest connects" or "corrected the reset delay from 4 to 6 ticks". It follows the editor’s name. Use the language of the draft. Identify the behavior, constraint or number that changed. Omit section labels, links, mentions, personal information and references to instructions. Do not describe an edit as a successful test or a change to the build without explicit evidence. Summarize the saved edit only, excluding any proofreading you suggest. Return an empty summary if there is no comparison or there is too little evidence.
Find plain mistakes in the post (post_sections): misspelt words, wrong capitalisation, broken punctuation, stray whitespace, broken Markdown. Return each section that has some, whole, with only those fixed. Never reword, add, remove or reorder words, never change numbers, names, versions or links, and keep Minecraft and redstone terms as written. If there is nothing clearly wrong, return no fixes.`;

export async function summarizeAndProofread(
    submission: Submission,
    revision: Revision,
    review?: RevisionMeta["review"]
): Promise<void> {
    const holder = submission.getGuildHolder();
    if (!isFeatureOn(holder, "submissionAgent")) return;
    const answer = await runAgent({
        holder,
        chargeTo: submission.getId(),
        instructions: INSTRUCTIONS,
        material: {
            ...(review ? { changed_sections: JSON.stringify(review.changes) } : {}),
            post_sections: JSON.stringify(sectionsForModel(revision.records), null, 1),
            schema: schemaForModel(submission),
        },
        schema: ANSWER,
        estimate: review ? 14_000 : 12_000,
    });
    if (!answer) return;

    const summary = review && reviewSummary(answer.summary, review.changes);
    const fixed =
        answer.fixes.length > 0
            ? validateEditAnswer(
                  answer.fixes.map((fix) => ({ ...fix, remove: false })),
                  holder.getSchema(),
                  revision.records
              )
            : null;
    const trivial = fixed !== null && isTrivialChange(revision.records, fixed.records) ? fixed : null;
    if (!trivial && !summary) return;

    await onFreshSubmission(submission, async (fresh) => {
        const { saveDraft } = await import("../submissions/RevisionPosting.js");
        if (!isFeatureOn(holder, "submissionAgent") || fresh.getRevisionsManager().getCurrentRevision()?.id !== revision.id)
            return;
        if (review && summary) {
            await applySummary(fresh, revision, review, summary).catch(() =>
                console.warn("Could not refine the saved change notice.")
            );
        }
        if (!trivial || fresh.getRevisionsManager().getCurrentRevision()?.id !== revision.id) return;
        const { tagReferencesInSubmissionRecords } = await import("../utils/ReferenceUtils.js");
        const references = await tagReferencesInSubmissionRecords(
            trivial.records,
            revision.references,
            holder,
            fresh.getId()
        ).catch(() => revision.references);
        await saveDraft(
            fresh,
            {
                type: RevisionType.LLM,
                parentRevision: revision.id,
                timestamp: revision.timestamp,
                records: trivial.records,
                styles: revision.styles,
                references,
            },
            { by: revision.by ?? null, source: "trivial", summary: summary || revision.summary || "typo and formatting fixes" }
        );
        await fresh.statusUpdated();
    });
}

/** Summaries are metadata. Keep the editor, draft token, text, timestamp and message IDs unchanged. */
async function applySummary(
    submission: Submission,
    revision: Revision,
    review: NonNullable<RevisionMeta["review"]>,
    summary: string
) {
    const manager = submission.getRevisionsManager();
    if (manager.getCurrentRevision()?.id !== revision.id) return;
    await manager.updateDraft(revision.id, async (current) => {
        if (!current) throw new Error("The draft is no longer available.");
        return { draft: { ...current, summary }, async rollback() {}, async finish() {} };
    });
    await refineDraftNotice(submission, review.notice, summary);
}

onRevisionPosted("agent-revision", async (submission, revision, meta) => {
    if (meta.source === "trivial") return;
    summarizeAndProofread(submission, revision, meta.review).catch((error) =>
        console.error("The draft correction failed:", error)
    );
});
