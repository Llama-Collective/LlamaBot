import { sessionFileText } from "../crea/SessionAttachment.js";
import { currentCounts, outcomeLine } from "../crea/FindingOverview.js";
import { deduplicateAttachmentNames } from "../utils/attachments/FileNames.js";
import { onFreshSubmission } from "../agent/PendingStore.js";
import { feedbackFor } from "../agent/FeedbackAccess.js";
import { z } from "zod";
import { runAgent } from "../agent/Agent.js";
import { isFeatureOn } from "../features/Features.js";
import type { ArchiveEntryData } from "../archive/ArchiveEntry.js";
import type { Submission } from "../submissions/Submission.js";
import { SubmissionConfigs } from "../submissions/SubmissionConfigs.js";
import type { AnnouncementDraft } from "../submissions/SubmissionState.js";
import type { AllAuthorPropertiesAccessor, Author } from "../submissions/Author.js";
import { postToMarkdown } from "../utils/MarkdownUtils.js";
import {
    anythingChanged, changedSections, checkDraft, compareFiles, factsBasis, factualTitle, filesChanged, fit, minimumSize,
    type ChangeFacts, type DraftAnswer,
} from "./AnnouncementCheck.js";

/**
 * The update announcement drafted for the next publish (plan §11.8; decisions 32, 82–84; flag aiAnnouncements). The
 * agent sees the whole change within the archive: the section diffs, the files, the last edit since the last
 * publish, the feedback resolved and the Crea record. It writes for the archive's readers; the person publishing reads
 * it in the publish preview and may change it, so nothing AI-written is posted unseen. Numbers and the list of what
 * changed come from the data, and a draft that disagrees with the data is refused.
 */

/** The title fits the modal's commit message field and an embed title; the body the detailed field. */
export const TITLE_MAX = 200;
export const BODY_MAX = 1000;

const DRAFT_SCHEMA = z.object({
    title: z.string().describe("At most 180 characters, after the entry code: what changed for someone who uses the design, e.g. \"fixes the west-facing jam; now tileable\". No code prefix."),
    body: z.string().describe("At most 900 characters of plain Markdown for the archive's readers: what changed in behaviour, rates or compatibility; why (the feedback it answers); who contributed; the testing evidence; and when the files changed, a line starting \"Do I need to rebuild?\" with the answer. For a new entry: what it is, its key specifications and its testing status. Facts only from the material."),
    size: z.enum(["major", "minor", "trivial"]).describe("major: the design or files changed, or a status change; minor: substantive text; trivial: typos, formatting, a tag tidy-up."),
    sectionsMentioned: z.array(z.string()).describe("The ids of the sections this announcement says changed: exactly the ids listed under changed_sections."),
});

const INSTRUCTIONS = `Write a plain Minecraft archive announcement and commit message. Lead with what changed for builders. Describe the actual tested result only when supplied, without extending it to untested behavior. Do not infer a rename from a filename change. Use supplied facts and numbers only. Avoid hype, AI references, links, mentions and unnecessary “you”. In sectionsMentioned list exactly the changed section IDs.`;

function testingSummary(submission: Submission) {
    const config = submission.getConfigManager();
    const record = config.getConfig(SubmissionConfigs.CREA_RECORD);
    if (!record?.people) return "(no Crea evidence available)";
    const counts = currentCounts(record, config.getConfig(SubmissionConfigs.ATTACHMENTS));
    const result = counts && outcomeLine(counts);
    return `Crea testing. ${result || "No current verdict"}. Only current pass/fail checks determine the verdict.${counts ? ` Current checks: ${counts.pass} passed, ${counts.fail} failed.` : ""}`;
}

/** An author as compared between versions: their Discord id, or the name of one without an account. */
function authorKey(author: Author): string {
    return (author as AllAuthorPropertiesAccessor).id ?? author.username;
}

/** What changed between the published entry (if any) and the submission as it is now. */
export async function changeFacts(submission: Submission): Promise<{ facts: ChangeFacts; old: ArchiveEntryData | null; basis: string }> {
    const config = submission.getConfigManager();
    const found = await submission.getGuildHolder().getRepositoryManager().findEntryBySubmissionId(submission.getId());
    const old = found ? found.entry.getData() : null;
    const revisionRef = submission.getRevisionsManager().getCurrentRevision();
    const revision = revisionRef ? await submission.getRevisionsManager().getRevisionById(revisionRef.id) : null;
    const records = revision?.records ?? {};
    const selected = config.getConfig(SubmissionConfigs.ATTACHMENTS) ?? [];
    // Compare filenames in the same form the publisher writes to the repository.
    const attachments = (old ? deduplicateAttachmentNames(selected, old.code + "_") : selected)
        .map(({ name, hash, id, description }) => ({ name, hash, id, description }));
    const images = (config.getConfig(SubmissionConfigs.IMAGES) ?? []).map(image => image.hash ?? image.name);
    const authors = (config.getConfig(SubmissionConfigs.AUTHORS) ?? []).map(authorKey).sort();
    const tags = (config.getConfig(SubmissionConfigs.TAGS) ?? []).map(tag => tag.name).sort();
    // A changed section name or "files replaced" alone does not distinguish successive edits to that same section or file.
    const result = (facts: ChangeFacts) => ({
        old, facts, basis: factsBasis(facts, revisionRef?.id ?? null, {
            previous: old?.updatedAt, name: config.getConfig(SubmissionConfigs.NAME), authors, tags, images, attachments,
            category: config.getConfig(SubmissionConfigs.ARCHIVE_CHANNEL_ID), testing: testingSummary(submission),
            cover: config.getConfig(SubmissionConfigs.IMAGES)?.map(({id, name, alt}) => [id, name, alt]),
            resolved: feedbackFor(submission).filter(item => item.state === "resolved" && (item.resolvedAt ?? 0) > (old?.updatedAt ?? 0)),
        }),
    });
    if (!old) {
        return result({ isNew: true, sections: Object.keys(records).sort(), filesAdded: attachments.map(file => file.name).sort(), filesRemoved: [], filesReplaced: [], authorsChanged: false, tagsChanged: false, imagesChanged: false, nameChanged: false });
    }
    const files = compareFiles(old.attachments.map(file => ({ name: file.name, hash: file.hash })), attachments);
    return result({
        isNew: false,
        sections: changedSections(old.records, records),
        filesAdded: files.added,
        filesRemoved: files.removed,
        filesReplaced: files.replaced,
        authorsChanged: JSON.stringify(old.authors.map(authorKey).sort()) !== JSON.stringify(authors),
        tagsChanged: JSON.stringify(old.tags.map(tag => tag.name).sort()) !== JSON.stringify(tags),
        imagesChanged: JSON.stringify(old.images.map(image => image.hash ?? image.name)) !== JSON.stringify(images),
        nameChanged: old.name !== config.getConfig(SubmissionConfigs.NAME),
    });
}

/** The draft for the submission as it is now, when it is still fresh. */
export async function freshDraft(submission: Submission): Promise<AnnouncementDraft | null> {
    const stored = submission.getConfigManager().getConfig(SubmissionConfigs.ANNOUNCEMENT);
    if (!stored) return null;
    return stored.basis === (await changeFacts(submission)).basis ? stored : null;
}

/**
 * Drafts (or re-drafts) the announcement and stores it. Returns the stored draft: the agent's when it passed the
 * checks, else a factual one. Null if disabled, deleted or changed while the model was running.
 */
export async function draftAnnouncement(submission: Submission): Promise<AnnouncementDraft | null> {
    const holder = submission.getGuildHolder();
    if (!isFeatureOn(holder, "aiAnnouncements")) return null;
    const config = submission.getConfigManager();
    const { facts, old, basis } = await changeFacts(submission);
    const code = old?.code ?? "";
    const fallback: AnnouncementDraft = {
        basis,
        title: fit(withoutCode(factualTitle(code || config.getConfig(SubmissionConfigs.NAME), facts)), TITLE_MAX),
        body: filesChanged(facts) ? fit(`Files changed: ${[...facts.filesReplaced, ...facts.filesAdded].join(", ") || "removed files"}. Do I need to rebuild? Compare the new files with your build before rebuilding.`, BODY_MAX) : "",
        size: minimumSize(facts),
        at: Date.now(), source: "facts",
    };
    if (!anythingChanged(facts)) {
        return storeDraft(submission, { ...fallback, size: "trivial" });
    }

    const material = await announcementMaterial(submission, facts, old);
    let answer: DraftAnswer | null = null;
    let problems: string[] = [];
    for (let attempt = 0; attempt < 2 && answer === null; attempt++) {
        const result = await runAgent({
            holder,
            chargeTo: submission.getId(),
            instructions: INSTRUCTIONS + (problems.length ? `\n\nA previous draft was refused because it ${problems.join("; ")}. Correct that.` : ""),
            material,
            schema: DRAFT_SCHEMA,
            estimate: 12_000,
        });
        if (!result) break;
        problems = checkDraft(result, facts);
        if (problems.length === 0) answer = result;
    }
    const sizes = ["trivial", "minor", "major"] as const;
    const draft: AnnouncementDraft = answer
        ? {
            basis,
            title: fit(withoutCode(answer.title), TITLE_MAX),
            body: fit(answer.body, BODY_MAX),
            size: sizes[Math.max(sizes.indexOf(answer.size), sizes.indexOf(minimumSize(facts)))],
            at: Date.now(), source: "model",
        }
        : fallback;
    return storeDraft(submission, draft);
}

/**
 * Stores the draft on the submission as it is now, in its work queue: the model calls took a while, and the object
 * this started from may have been reloaded meanwhile. Never call it from inside that queue.
 */
async function storeDraft(submission: Submission, draft: AnnouncementDraft): Promise<AnnouncementDraft | null> {
    let saved = false;
    await onFreshSubmission(submission, async fresh => {
        if (!isFeatureOn(fresh.getGuildHolder(), "aiAnnouncements") || (await changeFacts(fresh)).basis !== draft.basis) return;
        fresh.getConfigManager().setConfig(SubmissionConfigs.ANNOUNCEMENT, draft);
        await fresh.save();
        saved = true;
    });
    return saved ? draft : null;
}

/** The archive and git each add the final code once, including after a move. */
function withoutCode(title: string) {
    return title.trim().replace(/^[A-Z][A-Z_-]{0,12}\d{2,8}:\s*/, "").trim() || "Updated submission";
}

/** Everything the agent reads, as named blocks (each is untrusted data). */
async function announcementMaterial(submission: Submission, facts: ChangeFacts, old: ArchiveEntryData | null): Promise<Record<string, string>> {
    const config = submission.getConfigManager();
    const holder = submission.getGuildHolder();
    const revisions = submission.getRevisionsManager();
    const currentRef = revisions.getCurrentRevision();
    const current = currentRef ? await revisions.getRevisionById(currentRef.id) : null;
    const styles = holder.getSchemaStyles();
    const since = old?.updatedAt ?? 0;
    const sectionDiffs = facts.sections.map(section => {
        const before = old ? JSON.stringify(old.records[section] ?? null) : "(none)";
        const after = JSON.stringify(current?.records[section] ?? null);
        return `## ${section}\nbefore: ${before.slice(0, 3000)}\nafter: ${after.slice(0, 3000)}`;
    });
    const resolved = feedbackFor(submission).filter(item => item.state === "resolved" && (item.resolvedAt ?? 0) > since);
    const selected = config.getConfig(SubmissionConfigs.ATTACHMENTS) ?? [];
    const attachments = old ? deduplicateAttachmentNames(selected, old.code + "_") : selected;
    return {
        entry: `name: ${config.getConfig(SubmissionConfigs.NAME)}\ncode: ${old?.code ?? "(new; not assigned yet)"}\nis_new: ${facts.isNew}`,
        changed_sections: facts.sections.join(", ") || "(none)",
        facts: JSON.stringify(facts, null, 2),
        section_changes: sectionDiffs.join("\n\n") || "(no text changes)",
        post_now: current ? postToMarkdown(current.records, current.styles, styles).slice(0, 8000) : "",
        files_now: attachments.map(file => `- ${file.name}${file.creaSessions?.length ? ` (${sessionFileText(file)} from file metadata)`
            : file.litematic ? ` (${JSON.stringify(file.litematic)})` : ""}`).join("\n") || "(none)",
        last_edit: current && current.timestamp > since && current.summary || "(none recorded)",
        feedback_resolved: resolved.map(item => `- ${item.text}${item.resolution?.note ? ` (${item.resolution.note})` : ""}`).join("\n") || "(none recorded)",
        authors: (config.getConfig(SubmissionConfigs.AUTHORS) ?? []).filter(author => !author.dontDisplay).map(author => (author as AllAuthorPropertiesAccessor).displayName ?? author.username).join(", "),
        crea_testing: testingSummary(submission),
    };
}
