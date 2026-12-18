import { randomUUID } from "node:crypto";
import { z } from "zod";
import { runAgent } from "../agent/Agent.js";
import { isFeatureOn } from "../features/Features.js";
import type { GuildHolder } from "../GuildHolder.js";
import { SubmissionConfigs } from "../submissions/SubmissionConfigs.js";
import { SubmissionStatus } from "../submissions/SubmissionStatus.js";
import { citationsExist, expireProposals, proposalExpiry, selectProposals, type ProposalDraft, type RecordLookup } from "./GuideCheck.js";
import { postGuideDigest } from "./GuideDigest.js";
import { changeGuides, readGuides } from "./GuideStore.js";
import { GuideBotState } from "./GuideState.js";
import { GUIDE_RUN_INTERVAL_MS, type GuideItem, type GuideObservation } from "./GuideTypes.js";

/**
 * The guide agent (plan §5.4–5.5; decisions 24, 25, 89–92), the third agent, separate from LlamaBot's submission agent
 * and Crea's assistant. Once a week per archive: step 1 mines observations from accepted submissions not yet mined
 * (factual, each citing record ids that are checked to exist); step 2 drafts a few proposed items per category from
 * the observations, the accepted, rejected and locked items and the charter. Proposals are reviewed one press at a
 * time in the digest. It reads only this archive's submissions (decision 27).
 */

const OBSERVATIONS = z.object({
    observations: z.array(z.object({
        text: z.string().describe("One factual sentence about what happened in testing or review, e.g. 'the west rotation jammed; fixed in a later revision', 'an editor asked for the overflow behaviour'. No names of people."),
        feedbackIds: z.array(z.string()).describe("Ids of the feedback items it rests on, from the material."),
        revisionIds: z.array(z.string()).describe("Ids of the revisions it rests on, from the material."),
    })).describe("At most 6 observations useful for testing future submissions of this kind; none when nothing is useful."),
});

const PROPOSALS = z.object({
    proposals: z.array(z.object({
        kind: z.enum(["test-set", "procedure", "check", "pitfall", "limit"]),
        text: z.string().describe("The item as a reader would follow it, one or two sentences."),
        strength: z.enum(["must", "should", "consider"]),
        rationale: z.string().describe("Why, in one sentence, from the observations."),
        evidence: z.array(z.string()).describe("Observation ids it rests on."),
        newEvidence: z.string().describe("Only when it repeats a rejected item: what is new since. Else empty."),
        charterOk: z.boolean().describe("Whether it obeys every rule of the charter."),
    })).describe("At most 3 items for this category, strongest evidence first; none when the evidence does not support any."),
});

/** Runs the weekly job when it is due (called from the guild's daily tasks). */
export async function guideAgentIfDue(holder: GuildHolder, now = Date.now()): Promise<void> {
    if (!isFeatureOn(holder, "testingGuides")) return;
    const state = holder.getBotState().getConfig(GuideBotState.GUIDES);
    if (state && now - state.lastRunAt < GUIDE_RUN_INTERVAL_MS) return;
    await runGuideAgent(holder, now);
}

/** One run: expire, mine, propose, commit, post the digest. */
export async function runGuideAgent(holder: GuildHolder, now = Date.now()): Promise<{ observations: number; proposals: number }> {
    const botState = holder.getBotState();
    const state = botState.getConfig(GuideBotState.GUIDES) ?? { lastRunAt: 0, mined: {}, digest: {} };
    state.lastRunAt = now;
    botState.setConfig(GuideBotState.GUIDES, state);

    const channels = await holder.getRepositoryManager().getChannelReferences();
    const manager = holder.getSubmissionsManager();
    const fresh: GuideObservation[] = [];
    const records = new Map<string, { feedbackIds: Set<string>; revisionIds: Set<string> }>();
    const lookup: RecordLookup = id => records.get(id) ?? null;
    let mined = 0;
    for (const id of await manager.getSubmissionsList()) {
        if (mined >= 20) break; // a bounded run; the rest wait for next week
        const submission = await manager.getSubmission(id).catch(() => null);
        if (!submission) continue;
        const config = submission.getConfigManager();
        if (config.getConfig(SubmissionConfigs.STATUS) !== SubmissionStatus.ACCEPTED) continue;
        const current = submission.getRevisionsManager().getCurrentRevision()?.id ?? "";
        if (state.mined[id] === current) continue;
        const channel = channels.find(candidate => candidate.id === config.getConfig(SubmissionConfigs.ARCHIVE_CHANNEL_ID));
        if (!channel) continue;
        const feedback = config.getConfig(SubmissionConfigs.FEEDBACK);
        const revisions = [];
        for (const ref of submission.getRevisionsManager().getRevisionsList()) {
            const revision = await submission.getRevisionsManager().getRevisionById(ref.id);
            if (revision) revisions.push({ id: revision.id, when: new Date(revision.timestamp).toISOString().slice(0, 10), summary: revision.summary ?? "", source: revision.source ?? "" });
        }
        records.set(id, { feedbackIds: new Set(feedback.map(item => item.id)), revisionIds: new Set(revisions.map(revision => revision.id)) });
        mined++;
        state.mined[id] = current;
        if (feedback.length === 0 && revisions.length < 2) continue;
        const crea = config.getConfig(SubmissionConfigs.CREA_RECORD);
        const answer = await runAgent({
            holder,
            chargeTo: "guides",
            instructions: "You read the record of one accepted submission to a Minecraft technical archive and note what future testers of this kind of device can learn: what was tested, which checks found real problems (failures later fixed in a revision), what editors asked for, which variations mattered. Cite the feedback and revision ids you rely on. Only facts from the material; never name people.",
            material: {
                category: `${channel.name} (${channel.code}): ${channel.description}`,
                submission: config.getConfig(SubmissionConfigs.NAME),
                feedback: feedback.map(item => `[${item.id}] ${item.kind} (${item.state}): ${item.text}${item.resolution?.revisionId ? ` — resolved by revision ${item.resolution.revisionId}` : ""}`).join("\n") || "(none)",
                revisions: revisions.map(revision => `[${revision.id}] ${revision.when} ${revision.source}: ${revision.summary}`).join("\n"),
                crea: crea && crea.people > 0 ? `Tested in Crea by ${crea.people} people.` : "(not tested in Crea)",
            },
            schema: OBSERVATIONS,
            estimate: 10_000,
        });
        for (const observation of answer?.observations ?? []) {
            const candidate: GuideObservation = {
                id: `o-${randomUUID().slice(0, 8)}`,
                at: now,
                category: channel.code,
                submissionId: id,
                text: observation.text.slice(0, 400),
                cites: [...observation.feedbackIds.map(feedbackId => ({ feedbackId })), ...observation.revisionIds.map(revisionId => ({ revisionId }))],
            };
            if (citationsExist(candidate, lookup)) fresh.push(candidate);
        }
    }
    botState.setConfig(GuideBotState.GUIDES, state);

    const existing = await readGuides(holder);
    const observations = [...existing.observations, ...fresh];
    const drafts: ProposalDraft[] = [];
    for (const code of new Set(observations.map(observation => observation.category))) {
        const channel = channels.find(candidate => candidate.code === code);
        const pool = observations.filter(observation => observation.category === code);
        const items = existing.items.filter(item => item.scope.category === code);
        const answer = await runAgent({
            holder,
            chargeTo: "guides",
            instructions: "You maintain a testing guide for one category of a Minecraft technical archive. From the observations, propose at most three items (a test set, procedure, check, pitfall or limit) that the evidence supports. Follow the charter. Never re-propose a rejected item unless there is new evidence, and then say what is new. Never propose changing a locked item. Do not repeat accepted or proposed items.",
            material: {
                category: channel ? `${channel.name} (${channel.code}): ${channel.description}` : code,
                charter: existing.charter,
                observations: pool.map(observation => `[${observation.id}] ${observation.text}`).join("\n"),
                accepted: items.filter(item => item.status === "accepted").map(item => `[${item.id}]${item.locked ? " (locked)" : ""} ${item.text}`).join("\n") || "(none)",
                proposed: items.filter(item => item.status === "proposed").map(item => `[${item.id}] ${item.text}`).join("\n") || "(none)",
                rejected: items.filter(item => item.status === "rejected").map(item => `[${item.id}] ${item.text} — rejected: ${item.reason ?? ""} (evidence ${item.evidence.join(", ")})`).join("\n") || "(none)",
            },
            schema: PROPOSALS,
            estimate: 10_000,
        });
        for (const proposal of answer?.proposals ?? []) {
            if (!proposal.charterOk) continue; // a proposal that breaks the charter never reaches the queue (§5.5.3)
            drafts.push({ kind: proposal.kind, text: proposal.text.slice(0, 500), strength: proposal.strength, scope: { category: code }, rationale: proposal.rationale.slice(0, 500), evidence: proposal.evidence, ...(proposal.newEvidence ? { newEvidence: proposal.newEvidence.slice(0, 300) } : {}) });
        }
    }

    let proposed: GuideItem[] = [];
    await changeGuides(holder, `weekly run: ${fresh.length} observations`, files => {
        const expired = expireProposals(files.items, now);
        files.observations.push(...fresh);
        const kept = selectProposals(drafts, files.items, files.observations);
        proposed = kept.map(draft => ({ id: `g-${randomUUID().slice(0, 8)}`, ...draft, status: "proposed", expiresAt: proposalExpiry(now), history: [{ at: now, by: "agent", action: "proposed" }] }));
        files.items.push(...proposed);
        return fresh.length > 0 || proposed.length > 0 || expired.length > 0;
    });
    await postGuideDigest(holder, proposed).catch(error => console.error("Failed to post the guide digest:", error));
    return { observations: fresh.length, proposals: proposed.length };
}
