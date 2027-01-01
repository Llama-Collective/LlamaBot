import { withJob, type Job } from "../staff/Jobs.js";
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import { z } from "zod";
import { runAgent } from "../agent/Agent.js";
import type { ArchiveEntry } from "../archive/ArchiveEntry.js";
import type { ArchiveChannelReference } from "../archive/RepositoryConfigs.js";
import { CREA_FOLDER, CREA_INDEX_FILE } from "../crea/CreaPublish.js";
import { isFeatureOn } from "../features/Features.js";
import type { GuildHolder } from "../GuildHolder.js";
import { safeJoinPath } from "../utils/SafePath.js";
import { expireProposals, proposalExpiry, selectProposals, type ProposalDraft } from "./GuideCheck.js";
import { postGuideDigest } from "./GuideDigest.js";
import { guideRecord, mineGuideRecord, type GuideRecord } from "./GuideEvidence.js";
import { changeGuides, readGuides } from "./GuideStore.js";
import { GuideBotState } from "./GuideState.js";
import { appliesTo, GUIDE_KINDS, GUIDE_RUN_INTERVAL_MS, GUIDE_STRENGTHS, scopeLabel, type GuideFiles, type GuideObservation } from "./GuideTypes.js";

/** One job per archive, regardless of whether a maintainer and the weekly task ask at the same time. */
type GuideResult = { observations: number; proposals: number; incomplete: boolean };
const running = new WeakMap<GuildHolder, Promise<GuideResult>>();
const batchLimit = 20;

const PROPOSALS = z.object({
    proposals: z.array(z.object({
        kind: z.enum(GUIDE_KINDS),
        text: z.string().describe("One or two practical sentences. For a conflict, describe only the contradiction."),
        strength: z.enum(GUIDE_STRENGTHS),
        appliesTo: z.enum(["server", "category"]).describe("Use server for transferable advice. Only use category if the test relies on a property specific to that category."),
        rationale: z.string().describe("Why, in one sentence, from the observations."),
        evidence: z.array(z.string()).describe("Ids of the supporting observations in this category."),
        newEvidence: z.string().describe("Only for a previously rejected or expired item. What changed? Otherwise empty."),
        conflictWith: z.string().nullable().describe("Only for evidence contradicting an accepted item, its id. Otherwise null."),
    })),
});
const CHARTER_CHECK = z.object({
    supported: z.array(z.number().int()).describe("Zero-based indices of items that meet all charter rules and are supported by the cited observations."),
});

/** The source channel determines the evidence, not where the resulting advice applies. */
export async function draftGuideItems(holder: GuildHolder, channel: ArchiveChannelReference, files: GuideFiles, now = Date.now()): Promise<ProposalDraft[] | null> {
    if (!isFeatureOn(holder, "testingGuides")) return null;
    const code = channel.code;
    const items = files.items.filter(item => appliesTo(item.scope, code));
    const observations = files.observations.filter(observation => observation.category === code).sort((a, b) => b.at - a.at).slice(0, 50);
    if (!observations.length) return [];
    const context = {
        category: `${channel.name} (${code}) — ${channel.description}`,
        charter: files.charter,
        observations: observations.map(row => {
            const source = row.cites[0];
            const label = source?.postCode ? `published statement in ${source.postCode}, section ${source.section}` : Object.keys(source ?? {}).join(", ");
            return `[${row.id}] submission ${row.submissionId} (${label}): ${row.text}`;
        }).join("\n"),
        existing: items.slice(-70).reverse().map(item =>
            `[${item.id}] ${scopeLabel(item.scope)} · ${item.status}${item.locked ? " (locked)" : ""} ${item.text} ${item.reason ?? ""} (evidence ${item.evidence.join(", ")})`).join("\n") || "(none)",
    };
    const answer = await runAgent({
        holder, chargeTo: "guides", schema: PROPOSALS, estimate: 12_000,
        instructions: "Propose up to three distinct practical tests under the server charter. Prefer server-wide guidance. A source category is evidence, not a restriction. Use category only for a test that depends on that category's mechanics. Retain conditions such as 'if directional'. Cite observations and explain applicability. Separate questions from results. No people, links, repeats or lock changes. Revisit rejected/expired items only with stated new evidence. Flag conflicts by accepted ID. Empty if unsupported.",
        material: context,
    });
    if (!answer || !isFeatureOn(holder, "testingGuides")) return null;
    const drafts: ProposalDraft[] = answer.proposals.slice(0, 3).map(proposal => ({
        kind: proposal.kind, text: proposal.text.trim().slice(0, 500), strength: proposal.strength,
        scope: proposal.appliesTo === "server" ? { guild: true } : { category: code },
        rationale: proposal.rationale.trim().slice(0, 500), evidence: proposal.evidence.slice(0, 6),
        ...(proposal.newEvidence.trim() ? { newEvidence: proposal.newEvidence.trim().slice(0, 300) } : {}),
        ...(proposal.conflictWith ? { conflictWith: proposal.conflictWith } : {}),
    }));
    const kept = selectProposals(drafts, files.items, observations, now);
    if (!kept.length) return [];
    const checked = await runAgent({
        holder, chargeTo: "guides", schema: CHARTER_CHECK, estimate: 10_000,
        instructions: "Independently check each test against the charter and citations. A guild-wide check must transfer across categories with its conditions intact. Reject an unjustified generalization. A single source can support transferable guidance. Omit uncertainty, invention, names, duplicates, rewrites and locked changes. Only flag conflicts for people to review. No extra evidence threshold.",
        material: { ...context, proposals: JSON.stringify(kept.map((draft, index) => ({ index, ...draft }))) },
    });
    if (!checked) return null;
    return kept.filter((_, i) => checked.supported.includes(i));
}

/** Cheap change detector for entries outside the live submission cache. New reports and Crea exports count too. */
async function marker(holder: GuildHolder, entry: ArchiveEntry): Promise<string> {
    const data = entry.getData();
    const stamp = async (path: string) => {
        const stat = await fs.stat(path).catch(() => null);
        return stat ? [stat.ino, stat.mtimeMs, stat.size] : null;
    };
    const file = await stamp(safeJoinPath(holder.getGuildFolder(), "submissions", data.id, "submission.json"));
    const index = await stamp(safeJoinPath(entry.getFolderPath(), CREA_FOLDER, CREA_INDEX_FILE));
    return JSON.stringify([2, data.post?.threadId, data.updatedAt, data.code, file, index]);
}

export async function guideAgentIfDue(holder: GuildHolder, now = Date.now()): Promise<void> {
    if (!isFeatureOn(holder, "testingGuides")) return;
    const state = holder.getBotState().getConfig(GuideBotState.GUIDES);
    if (state && now - state.lastRunAt < GUIDE_RUN_INTERVAL_MS) {
        // Retry only unsent messages. A transient failure need not wait a week.
        await postGuideDigest(holder, now);
        return;
    }
    await runGuideAgent(holder, now);
}

export function runGuideAgent(holder: GuildHolder, now = Date.now()): Promise<GuideResult> {
    const active = running.get(holder);
    if (active) return active;
    const job = withJob(holder, { kind: "Testing guides" }, task => run(holder, now, task)).finally(() => running.delete(holder));
    running.set(holder, job);
    return job;
}

async function run(holder: GuildHolder, now: number, job: Job): Promise<GuideResult> {
    const enabled = () => isFeatureOn(holder, "testingGuides");
    const stopped = { observations: 0, proposals: 0, incomplete: true };
    if (!enabled()) return stopped;
    const botState = holder.getBotState();
    const prior = botState.getConfig(GuideBotState.GUIDES);
    const repo = holder.getRepositoryManager();
    const manager = holder.getSubmissionsManager();
    const existing = await readGuides(holder);
    const candidates: { entry: ArchiveEntry; channel: ArchiveChannelReference; stamp: string }[] = [];
    const live = new Map<string, string>();
    const mined: Record<string, string> = {};
    await repo.iterateAllEntries(async (entry, _ref, channel) => {
        job.progress("Indexing published entries", live.size);
        const { id, post } = entry.getData();
        if (!post?.threadId || !/^\d+$/.test(id)) return;
        live.set(id, channel.code);
        const stamp = await marker(holder, entry);
        if (prior?.mined[id]?.startsWith(stamp + "/")) {
            mined[id] = prior.mined[id];
            if (!manager.cachedSubmission(id)) return;
        }
        candidates.push({ entry, channel, stamp });
    });
    // Begin with new publications, then changed records. No model calls hold the repository lock.
    candidates.sort((a, b) => Number(/^TG\d+$/i.test(b.entry.getData().code)) - Number(/^TG\d+$/i.test(a.entry.getData().code)) ||
        Number(!!prior?.mined[a.entry.getData().id]) - Number(!!prior?.mined[b.entry.getData().id]) ||
        b.entry.getData().updatedAt - a.entry.getData().updatedAt);
    const completed = new Map<string, { record: GuideRecord; stamp: string; observations: GuideObservation[] }>();
    let incomplete = false;
    for (const { entry, channel, stamp } of candidates) {
        job.progress("Reviewing evidence", completed.size, Math.min(candidates.length, batchLimit));
        if (!enabled()) return stopped;
        if (completed.size >= batchLimit) break;
        const id = entry.getData().id;
        const submission = await manager.getSubmission(id);
        if (!submission) continue;
        const record = await guideRecord(holder, submission, entry, channel);
        if (!record) continue;
        if (!record.sources.length || prior?.mined[id]?.endsWith("/" + record.fingerprint)) {
            mined[id] = `${stamp}/${record.fingerprint}`;
            continue;
        }
        const observations = await mineGuideRecord(holder, record, now);
        if (!observations) {
            incomplete = true;
            break;
        }
        completed.set(id, { record, stamp, observations });
    }
    const fresh = [...completed.values()].flatMap(row => row.observations)
        .filter(row => !existing.observations.some(old => old.id === row.id));
    const observations = [...existing.observations, ...fresh].filter(row => live.get(row.submissionId) === row.category);
    const drafts: ProposalDraft[] = [];
    for (const channel of await repo.getChannelReferences()) {
        job.progress("Preparing guide proposals", drafts.length);
        if (!enabled()) return stopped;
        if (!observations.some(row => row.category === channel.code)) continue;
        const items = await draftGuideItems(holder, channel, { ...existing, observations }, now);
        if (!items) {
            incomplete = true;
            break;
        }
        drafts.push(...items);
    }

    let added = 0, proposed = 0;
    job.progress("Saving guide changes", drafts.length);
    await job.commit(() => changeGuides(holder, "weekly evidence and proposals", async files => {
        const expired = expireProposals(files.items, now);
        // A decision made while a model was working wins. The next run can draft against the new rules.
        const sameContext = files.charter === existing.charter && !expired.length && JSON.stringify(files.items) === JSON.stringify(existing.items);
        if (!sameContext) incomplete = true;
        for (const [id, { record, stamp, observations }] of completed) {
            const current = await repo.findEntryBySubmissionId(id);
            const submission = current && await manager.getSubmission(id);
            const refreshed = current && submission && await guideRecord(holder, submission, current.entry, current.channelRef);
            if (refreshed?.fingerprint !== record.fingerprint) {
                incomplete = true;
                continue;
            }
            mined[id] = `${stamp}/${record.fingerprint}`;
            for (const observation of observations) {
                if (files.observations.some(item => item.id === observation.id)) continue;
                files.observations.push(observation);
                added++;
            }
        }
        const current = files.observations.filter(row => live.get(row.submissionId) === row.category);
        for (const draft of sameContext ? selectProposals(drafts, files.items, current, now) : []) {
            files.items.push({
                id: `g-${randomUUID().slice(0, 12)}`, ...draft, status: "proposed",
                expiresAt: proposalExpiry(now), history: [{ at: now, by: "agent", action: "proposed" }],
            });
            proposed++;
        }
        return !!(added || proposed || expired.length);
    }));
    if (!enabled()) return stopped;
    botState.setConfig(GuideBotState.GUIDES, {
        lastRunAt: incomplete ? 0 : now, mined,
        digest: botState.getConfig(GuideBotState.GUIDES)?.digest ?? {},
    });
    await botState.saveConfig();
    job.checkpoint();
    await postGuideDigest(holder, now);
    return { observations: added, proposals: proposed, incomplete };
}
