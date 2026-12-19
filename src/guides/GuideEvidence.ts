import { createHash } from "node:crypto";
import { z } from "zod";
import { runAgent } from "../agent/Agent.js";
import type { ArchiveEntry } from "../archive/ArchiveEntry.js";
import type { ArchiveChannelReference } from "../archive/RepositoryConfigs.js";
import { publishedIndex } from "../crea/PublishedIndex.js";
import { isFeatureOn } from "../features/Features.js";
import { recordText } from "../health/VersionRange.js";
import type { GuildHolder } from "../GuildHolder.js";
import type { Submission } from "../submissions/Submission.js";
import { SubmissionConfigs } from "../submissions/SubmissionConfigs.js";
import { SubmissionStatus } from "../submissions/SubmissionStatus.js";
import { citationsExist } from "./GuideCheck.js";
import type { GuideObservation } from "./GuideTypes.js";

type Citation = GuideObservation["cites"][number];
type Source = { label: string; text: string; cite: Citation };
export type GuideRecord = {
    submissionId: string;
    category: string;
    description: string;
    revision: string;
    fingerprint: string;
    sources: Source[];
};

const OBSERVATIONS = z.object({
    observations: z.array(z.object({
        source: z.number().int().describe("The source number in the supplied list."),
        quote: z.string().describe("Copy the shortest self-contained sentence or two that preserve the finding and its qualifications verbatim (8 to 400 characters)."),
    })).describe("At most six useful observations. Return none when nothing is useful."),
});

function digest(content: unknown): string {
    return createHash("sha256").update(JSON.stringify(content)).digest("hex").slice(0, 24);
}

function normalized(text: string): string {
    return text.replace(/\s+/g, " ").trim();
}

/** Exact excerpts are the observation. A plausible paraphrase paired with a real id is insufficient evidence. */
export function checkedObservations(record: GuideRecord, answer: z.infer<typeof OBSERVATIONS>, now: number): GuideObservation[] {
    const ids = {
        feedbackIds: new Set<string>(), revisionIds: new Set<string>(), timelines: new Set<number>(), reviewIds: new Set<string>(),
        sections: new Set<string>(),
    };
    for (const { cite } of record.sources) {
        if (cite.feedbackId) ids.feedbackIds.add(cite.feedbackId);
        if (cite.revisionId) ids.revisionIds.add(cite.revisionId);
        if (cite.timeline !== undefined) ids.timelines.add(cite.timeline);
        if (cite.reviewId) ids.reviewIds.add(cite.reviewId);
        if (cite.postCode && cite.section) ids.sections.add(`${cite.postCode}/${cite.section}`);
    }
    const accepted = new Map<number, GuideObservation>();
    for (const { source, quote } of answer.observations) {
        const row = record.sources[source];
        const text = normalized(quote);
        if (!row || accepted.has(source) || text.length < 8 || text.length > 400 || !row.text.includes(text)) continue;
        if (/@|<#[0-9]+>|https?:\/\/|\b\d{17,20}\b/i.test(text)) continue;
        const observation = {
            id: `o-${digest([record.submissionId, record.category, row.cite, row.text])}`,
            submissionId: record.submissionId, at: now, category: record.category,
            text, cites: [row.cite],
        };
        if (citationsExist(observation, id => id === record.submissionId ? ids : null)) accepted.set(source, observation);
        if (accepted.size === 6) break;
    }
    return [...accepted.values()];
}

/** An accepted post in this archive, with its published Crea copy. Opening a session is never a test result. */
export async function guideRecord(holder: GuildHolder, submission: Submission, entry: ArchiveEntry, channel: ArchiveChannelReference): Promise<GuideRecord | null> {
    const config = submission.getConfigManager();
    const data = entry.getData();
    if (!isFeatureOn(holder, "testingGuides") || submission.getGuildHolder() !== holder || submission.getId() !== data.id ||
        config.getConfig(SubmissionConfigs.STATUS) !== SubmissionStatus.ACCEPTED ||
        config.getConfig(SubmissionConfigs.ARCHIVE_CHANNEL_ID) !== channel.id ||
        !data.post?.threadId || config.getConfig(SubmissionConfigs.POST)?.threadId !== data.post.threadId) return null;
    const revisions = submission.getRevisionsManager();
    const revision = revisions.getCurrentRevision()?.id;
    if (!revision) return null;
    const sources: Source[] = [];
    const add = (label: string, text: string, cite: Citation) => {
        const value = normalized(text).slice(0, 800);
        if (value.length >= 8) sources.push({ label, text: value, cite });
    };
    const revisionIds = new Set(revisions.getRevisionsList().map(ref => ref.id));
    const feedback = config.getConfig(SubmissionConfigs.FEEDBACK);
    for (const item of feedback.filter(item => item.state !== "dismissed").slice(-40).reverse()) {
        const cite: Citation = { feedbackId: item.id };
        const fixed = item.resolution?.revisionId;
        if (fixed && revisionIds.has(fixed)) cite.revisionId = fixed;
        add(`${item.report ? "reader report" : item.kind}, ${item.state}${cite.revisionId ? ", resolved by revision" : ""}`, item.text, cite);
    }
    const index = await publishedIndex(holder.getGuildId(), entry);
    for (const timeline of index?.timelines.slice(-24) ?? []) {
        if (!timeline.name && !timeline.preview) continue;
        add("published timeline name and preview", [timeline.name, timeline.preview && JSON.stringify(timeline.preview)].filter(Boolean).join(" "), { timeline: timeline.branch });
    }
    const review = config.getConfig(SubmissionConfigs.AGENT);
    if (review?.reviewedRevisionId === revision) {
        for (const [i, line] of (review.review ?? []).entries()) add("pre-review suggestion", line, { revisionId: revision, reviewId: `${revision}/${i}` });
    }
    // Pre-agent archives have neither a feedback ledger nor revision summaries. Use only the relevant public
    // statements, preserving the post code and section. A design claim or procedure alone proves no result.
    const fixture = /^TG\d+$/i.test(data.code);
    const testing = /\b(?:tested|testing|measured|verified|failed|fails|breaks|jammed|jams|overflow(?:s|ed)?|rotations?|directional|update order|test sets?)\b/i;
    let passages = 0;
    for (const [section, content] of Object.entries(data.records ?? {})) {
        const explicit = fixture || /^(?:test[- ]?sets?|testing|test[- ]?results?|known[- ]?issues|pitfalls|limitations|negatives)$/i.test(section);
        if (!explicit && !/^(?:description|notes|features|considerations|compatibility|instructions)(?:$|:)/i.test(section)) continue;
        const text = normalized(recordText(content));
        const start = explicit ? 0 : text.search(testing);
        if (start < 0 || passages >= 8) continue;
        add(`${fixture ? "archived test fixture" : "published statement"} ${data.code} / ${section}`, text.slice(Math.max(0, start - 250)), { postCode: data.code, section });
        passages++;
    }
    for (const id of [...revisionIds].slice(-20).reverse()) {
        const row = await revisions.getRevisionById(id);
        if (row?.summary && row.summary !== "first draft") add("revision summary", row.summary, { revisionId: id });
    }
    return {
        submissionId: data.id, category: channel.code, revision, sources,
        description: `${channel.name} (${channel.code}) — ${data.name}`,
        fingerprint: digest([channel.code, revision, data.updatedAt, sources]),
    };
}

/** Null means the model did not complete. An empty array is a successful reading with no useful observations. */
export async function mineGuideRecord(holder: GuildHolder, record: GuideRecord, now = Date.now()): Promise<GuideObservation[] | null> {
    if (!isFeatureOn(holder, "testingGuides")) return null;
    if (!record.sources.length) return [];
    const answer = await runAgent({
        holder, chargeTo: "guides", schema: OBSERVATIONS, estimate: 10_000,
        instructions: "Find direct evidence useful for future testing of this kind of Minecraft device. Look for observed failures, tests and fixes, archived test fixtures, useful reviewer questions and important variations. Select exact quotations from the numbered sources. Prefer a complete sentence over an ambiguous fragment. Never name people, include links or turn a published design claim, a suggestion, a session visit or a timeline name into a reported test result.",
        material: {
            submission: record.description,
            records: record.sources.map(({ label, text }, i) => `[${i}] ${label}: ${text}`).join("\n"),
        },
    });
    if (!answer) return null;
    const checked = checkedObservations(record, answer, now);
    return answer.observations.length && !checked.length ? null : checked;
}
