import { z } from "zod";
import { isFeatureOn } from "../features/Features.js";
import { RevisionType, type Revision } from "../submissions/Revision.js";
import type { RevisionMeta } from "../submissions/RevisionPosting.js";
import type { Submission } from "../submissions/Submission.js";
import { onRevisionPosted } from "../submissions/SubmissionHooks.js";
import { runAgent } from "./Agent.js";
import { isTrivialChange, oneLine, sectionsForModel, validateEditAnswer } from "./AgentRules.js";
import { schemaForModel, SECTION_SCHEMA } from "./EditJob.js";
import { onFreshSubmission } from "./PendingStore.js";

/**
 * After each revision, one call of the agent (decisions 65 and 79): the short line saying what a person changed, and
 * the formatting, typo and link fixes that apply without asking. A fix is applied only when isTrivialChange proves it
 * changes nothing else, as a revision of its own made by the bot ("trivial"); anything more is dropped. The line is
 * written only for revisions a person made without a summary of their own, where the archive shows lines (quietBot)
 * or History (panel). A trivial revision starts neither, so the bot never answers itself.
 */

const ANSWER = z.object({
    summary: z.string().describe("What the person changed, from changed_sections, at most 12 words, lower case, e.g. \"clarified the input side\". Empty when not asked."),
    fixes: z.array(SECTION_SCHEMA).describe("Only sections with spelling, typo, capitalisation, punctuation, whitespace or Markdown formatting mistakes, each given whole with those mistakes fixed and every word otherwise unchanged. Empty when there is nothing to fix."),
});

const INSTRUCTIONS = `You look after one post of a Minecraft technical archive after it was revised.
1. If asked (want_summary is yes), say in at most 12 words what changed between the sections before and after (changed_sections).
2. Find plain mistakes in the post (post_sections): misspelt words, wrong capitalisation, broken punctuation, stray whitespace, broken Markdown. Return each section that has some, whole, with only those fixed. Never reword, add, remove or reorder words, never change numbers, names, versions or links, and keep Minecraft and redstone terms as written. If there is nothing clearly wrong, return no fixes.`;

function changedSectionsText(before: Revision["records"] | null, after: Revision["records"]): string {
    if (before === null) return "first draft";
    const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])].filter(key => JSON.stringify(before[key]) !== JSON.stringify(after[key]));
    if (keys.length === 0) return "no text changes";
    return keys.map(key => `[${key}]\nbefore: ${JSON.stringify(before[key] ?? null)}\nafter: ${JSON.stringify(after[key] ?? null)}`).join("\n\n");
}

async function afterRevision(submission: Submission, revision: Revision, meta: RevisionMeta): Promise<void> {
    const holder = submission.getGuildHolder();
    const wantSummary = meta.by !== null && meta.summary === undefined && (isFeatureOn(holder, "quietBot") || isFeatureOn(holder, "panel"));
    const parent = revision.parentRevision ? await submission.getRevisionsManager().getRevisionById(revision.parentRevision) : null;
    const answer = await runAgent({
        holder,
        chargeTo: submission.getId(),
        instructions: INSTRUCTIONS,
        material: {
            want_summary: wantSummary ? "yes" : "no",
            changed_sections: wantSummary ? changedSectionsText(parent?.records ?? null, revision.records) : "not asked",
            post_sections: JSON.stringify(sectionsForModel(revision.records), null, 1),
            schema: schemaForModel(submission),
        },
        schema: ANSWER,
        estimate: 12_000,
    });
    if (!answer) return;

    const summary = wantSummary ? oneLine(answer.summary) : "";
    const fixed = answer.fixes.length > 0 ? validateEditAnswer(answer.fixes.map(fix => ({ ...fix, remove: false })), holder.getSchema(), revision.records) : null;
    const trivial = fixed !== null && isTrivialChange(revision.records, fixed.records) ? fixed : null;
    if (!summary && !trivial) return;

    await onFreshSubmission(submission, async fresh => {
        const { postRevision, updateRevisionSummary } = await import("../submissions/RevisionPosting.js");
        if (summary) await updateRevisionSummary(fresh, revision.id, summary).catch(error => console.error("Failed to write the revision's line:", error));
        // Only onto the revision that was read: when the post moved on meanwhile, the fix is dropped.
        if (!trivial || fresh.getRevisionsManager().getCurrentRevision()?.id !== revision.id) return;
        const { tagReferencesInSubmissionRecords } = await import("../utils/ReferenceUtils.js");
        const references = await tagReferencesInSubmissionRecords(trivial.records, revision.references, holder, fresh.getId()).catch(() => revision.references);
        await postRevision(fresh, {
            type: RevisionType.LLM,
            parentRevision: revision.id,
            timestamp: Date.now(),
            records: trivial.records,
            styles: revision.styles,
            references,
        }, { by: null, source: "trivial", summary: "typo and formatting fixes" }, true);
        await fresh.statusUpdated();
    });
}

onRevisionPosted("agent-revision", async (submission, revision, meta) => {
    if (!isFeatureOn(submission.getGuildHolder(), "submissionAgent")) return;
    if (meta.source === "trivial") return;
    // Revision hooks run where the revision was posted (an interaction, the extraction): the call runs after, never inside.
    afterRevision(submission, revision, meta).catch(error => console.error("The revision agent failed:", error));
});
