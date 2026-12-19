import { z } from "zod";
import { isFeatureOn } from "../features/Features.js";
import { RevisionType, type Revision } from "../submissions/Revision.js";
import type { Submission } from "../submissions/Submission.js";
import { onRevisionPosted } from "../submissions/SubmissionHooks.js";
import { runAgent } from "./Agent.js";
import { isTrivialChange, sectionsForModel, validateEditAnswer } from "./AgentRules.js";
import { schemaForModel, SECTION_SCHEMA } from "./EditJob.js";
import { onFreshSubmission } from "./PendingStore.js";

/** Correct trivial errors in the live draft. The model sees only that draft and never generates a change log. */
const ANSWER = z.object({
    fixes: z.array(SECTION_SCHEMA).describe("Only sections with spelling, typo, capitalisation, punctuation, whitespace or Markdown formatting mistakes, each given whole with those mistakes fixed and every word otherwise unchanged. Empty when there is nothing to fix."),
});

const INSTRUCTIONS = `You look after one post of a Minecraft technical archive after it was edited.
Find plain mistakes in the post (post_sections): misspelt words, wrong capitalisation, broken punctuation, stray whitespace, broken Markdown. Return each section that has some, whole, with only those fixed. Never reword, add, remove or reorder words, never change numbers, names, versions or links, and keep Minecraft and redstone terms as written. If there is nothing clearly wrong, return no fixes.`;

async function afterEdit(submission: Submission, revision: Revision): Promise<void> {
    const holder = submission.getGuildHolder();
    const answer = await runAgent({
        holder,
        chargeTo: submission.getId(),
        instructions: INSTRUCTIONS,
        material: {
            post_sections: JSON.stringify(sectionsForModel(revision.records), null, 1),
            schema: schemaForModel(submission),
        },
        schema: ANSWER,
        estimate: 12_000,
    });
    if (!answer) return;

    const fixed = answer.fixes.length > 0 ? validateEditAnswer(answer.fixes.map(fix => ({ ...fix, remove: false })), holder.getSchema(), revision.records) : null;
    const trivial = fixed !== null && isTrivialChange(revision.records, fixed.records) ? fixed : null;
    if (!trivial) return;

    await onFreshSubmission(submission, async fresh => {
        const { saveDraft } = await import("../submissions/RevisionPosting.js");
        if (!isFeatureOn(holder, "submissionAgent") || fresh.getRevisionsManager().getCurrentRevision()?.id !== revision.id) return;
        const { tagReferencesInSubmissionRecords } = await import("../utils/ReferenceUtils.js");
        const references = await tagReferencesInSubmissionRecords(trivial.records, revision.references, holder, fresh.getId()).catch(() => revision.references);
        await saveDraft(fresh, {
            type: RevisionType.LLM,
            parentRevision: revision.id,
            timestamp: Date.now(),
            records: trivial.records,
            styles: revision.styles,
            references,
        }, { by: null, source: "trivial", summary: "typo and formatting fixes" });
        await fresh.statusUpdated();
    });
}

onRevisionPosted("agent-revision", async (submission, revision, meta) => {
    if (!isFeatureOn(submission.getGuildHolder(), "submissionAgent")) return;
    if (meta.source === "trivial") return;
    afterEdit(submission, revision).catch(error => console.error("The draft correction failed:", error));
});
