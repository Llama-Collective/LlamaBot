import { withJob } from "../staff/Jobs.js";
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import { ChannelType } from "discord.js";
import { z } from "zod";
import { runAgent } from "../agent/Agent.js";
import { CREA_VERSION } from "../agent/PreReviewRules.js";
import { getCommentsFilePath, readCommentsFile } from "../archive/ArchiveComments.js";
import { RepositoryConfigs } from "../archive/RepositoryConfigs.js";
import { Config, isObjectOrNull } from "../config/ConfigManager.js";
import { publishedIndex } from "../crea/PublishedIndex.js";
import { isFeatureOn } from "../features/Features.js";
import type { GuildHolder } from "../GuildHolder.js";
import { markBoardDirty } from "../review/BoardMessage.js";
import { registerBoardSection, registerDigestSection } from "../review/BoardSections.js";
import { SubmissionConfigs } from "../submissions/SubmissionConfigs.js";
import type { FeedbackItem } from "../submissions/SubmissionState.js";
import { safeJoinPath } from "../utils/SafePath.js";
import { WorkQueue } from "../utils/WorkQueue.js";
import { recordsText } from "./VersionRange.js";
import { dictionaryCandidates, entryText, inspectEntry, ISSUE_NAMES, tidyEntry, tidyKey, type EntryFacts, type Issue, type IssueKind, type Tidy } from "./HealthRules.js";
import { checkDueLinks, externalLinks, type LinkChecks } from "./LinkChecks.js";

export type HealthState = {
    scan: string;
    scannedAt: number;
    release: { version: string; since: number };
    entries: number;
    issues: Issue[];
    pending: Tidy[];
    decided: string[];
    links: LinkChecks;
    linksCheckedAt: number;
};

export const HEALTH = new Config<HealthState | null>("archive_health", null, isObjectOrNull);
const DAY = 86_400_000;
const queues = new WeakMap<GuildHolder, WorkQueue>();

/** A saved scan can contain issue categories retired since the last refresh. */
export function readHealth(holder: GuildHolder): HealthState | null {
    const snapshot = holder.getBotState().getConfig(HEALTH);
    if (!snapshot) return null;
    return { ...snapshot, issues: snapshot.issues.filter(issue => Object.hasOwn(ISSUE_NAMES, issue.kind)) };
}

/** Review actions and new snapshots must not overwrite each other. */
export function healthQueue(holder: GuildHolder): WorkQueue {
    let queue = queues.get(holder);
    if (!queue) {
        queue = new WorkQueue();
        queues.set(holder, queue);
    }
    return queue;
}

async function reportsFor(holder: GuildHolder, id: string): Promise<FeedbackItem[]> {
    if (!/^\d+$/.test(id)) return [];
    const cached = holder.getSubmissionsManager().cachedSubmission(id);
    let feedback = cached?.getConfigManager().getConfig(SubmissionConfigs.FEEDBACK);
    if (!feedback) {
        const file = safeJoinPath(holder.getGuildFolder(), "submissions", id, "submission.json");
        const raw = await fs.readFile(file, "utf-8").then(text => JSON.parse(text)?.[SubmissionConfigs.FEEDBACK.id]).catch(() => null);
        if (!Array.isArray(raw)) return [];
        feedback = raw;
    }
    return feedback.filter(item => item?.report && item.state === "open");
}

const DEFINITIONS = z.object({ entries: z.array(z.object({ term: z.string(), definition: z.string() })) });

async function dictionaryChanges(holder: GuildHolder, facts: EntryFacts[], previous: HealthState | null, runModel: boolean): Promise<Tidy[]> {
    const terms = await holder.getDictionaryManager().listEntries();
    const known = new Set(terms.flatMap(entry => entry.terms.map(term => term.toLowerCase())));
    const texts = facts.map(({ entry }) => ({ code: entry.code, text: recordsText(entry.records) }));
    const candidates = dictionaryCandidates(texts, known);
    const kept = (previous?.pending ?? []).filter(change => change.kind === "dictionary" && candidates.has(change.term));
    const selected = [...candidates].filter(([term]) => !previous?.decided.includes(`dictionary/${term}`)
        && !kept.some(change => change.kind === "dictionary" && change.term === term)).slice(0, Math.max(0, 3 - kept.length));
    if (!runModel || !selected.length) return kept;
    const examples = selected.map(([term, codes]) => {
        const lines = texts.filter(post => codes.includes(post.code)).map(post => {
            const start = post.text.indexOf(term);
            return `${post.code}: ${post.text.slice(Math.max(0, start - 160), start + 200)}`;
        });
        return `${term}\n${lines.join("\n")}`;
    });
    const answer = await runAgent({
        holder, chargeTo: "dictionary", schema: DEFINITIONS, material: { examples: examples.join("\n\n") },
        instructions: "Define each consistent technical Minecraft term in one sentence. Omit ambiguous or generic terms, personal names or initials, links and mentions.",
    });
    for (const { term, definition } of answer?.entries ?? []) {
        const match = selected.find(([candidate]) => candidate === term);
        if (!match || !definition.trim() || /https?:|@/.test(definition) || kept.some(change => change.kind === "dictionary" && change.term === term)) continue;
        kept.push({ kind: "dictionary", term, examples: match[1], definition: definition.trim().slice(0, 220), code: "", entryId: "", updatedAt: 0 });
    }
    return kept;
}

/** One read-only pass over this archive. Network checks run only in the scheduled job, outside the repository lock. */
export async function scanHealth(holder: GuildHolder, scheduled = false, now = Date.now()): Promise<HealthState | null> {
    if (!isFeatureOn(holder, "archiveHealth")) return null;
    return withJob(holder, { kind: "Archive health" }, job => healthQueue(holder).run(async () => {
        job.progress("Checking entries");
        if (!isFeatureOn(holder, "archiveHealth")) return null;
        const state = holder.getBotState();
        const previous = state.getConfig(HEALTH);
        const repo = holder.getRepositoryManager();
        const facts: EntryFacts[] = [];
        const urls = new Set<string>();
        const offered = new Map<string, string[]>();
        const sections = Object.keys(holder.getSchema().properties ?? {});
        const tags = repo.getConfigManager().getConfig(RepositoryConfigs.GLOBAL_TAGS).map(tag => tag.name);
        const changes: Tidy[] = [];
        await repo.iterateAllEntries(async (item, _ref, channel) => {
            job.progress("Checking entries", facts.length);
            const entry = item.getData();
            const comments = await readCommentsFile(getCommentsFilePath(item.getFolderPath())).catch(() => null);
            const published = await publishedIndex(holder.getGuildId(), item);
            const row: EntryFacts = {
                entry, channel, comments: (comments ?? []).map(comment => comment.content),
                reports: await reportsFor(holder, entry.id), recordAt: published?.exported ?? null,
            };
            facts.push(row);
            for (const url of externalLinks(entryText(row))) urls.add(url);
            if (!offered.has(channel.id)) {
                const forum = holder.getGuild().channels.cache.get(channel.id);
                offered.set(channel.id, forum?.type === ChannelType.GuildForum ? forum.availableTags.map(tag => tag.name) : []);
            }
            changes.push(...tidyEntry(entry, sections, tags, offered.get(channel.id) ?? []));
        });
        job.progress("Checking links", facts.length);
        const due = scheduled && (!previous?.linksCheckedAt || now - previous.linksCheckedAt >= DAY);
        const links = due ? await checkDueLinks(urls, previous?.links ?? {}, now) : previous?.links ?? {};
        const release = previous?.release.version === CREA_VERSION ? previous.release
            : { version: CREA_VERSION, since: previous ? now : Date.UTC(2026, 11, 18) };
        const issues = facts.flatMap(row => inspectEntry(row, links, release));
        const dictionary = await dictionaryChanges(holder, facts, previous, due);
        const decided = previous?.decided ?? [];
        const pending = [...changes, ...dictionary].filter(change => !decided.includes(tidyKey(change)));
        if (!isFeatureOn(holder, "archiveHealth")) return null;
        const snapshot: HealthState = {
            scan: randomUUID(), scannedAt: now, entries: facts.length, release, issues, pending, decided, links,
            linksCheckedAt: due ? now : previous?.linksCheckedAt ?? 0,
        };
        job.checkpoint();
        state.setConfig(HEALTH, snapshot);
        await state.saveConfig();
        markBoardDirty(holder);
        return snapshot;
    }));
}

/** Coalesce publish, retract and report events so a batch redraws the board only once. */
const timers = new WeakMap<GuildHolder, NodeJS.Timeout>();
export function requestHealthScan(holder: GuildHolder) {
    if (!isFeatureOn(holder, "archiveHealth") || timers.has(holder)) return;
    timers.set(holder, setTimeout(() => {
        timers.delete(holder);
        scanHealth(holder).catch(error => console.error("Archive health refresh failed:", error));
    }, 10_000).unref());
}

export function healthSummary(snapshot: HealthState): string[] {
    const counts: string[] = [];
    for (const kind of Object.keys(ISSUE_NAMES) as IssueKind[]) {
        const count = snapshot.issues.filter(issue => issue.kind === kind).length;
        if (count) counts.push(`${count} ${ISSUE_NAMES[kind].toLowerCase()}`);
    }
    const lines = [counts.join(" · ") || `${snapshot.entries} entries checked. No open issues.`];
    const first = snapshot.issues.filter(issue => issue.url).sort((a, b) => (a.at ?? Infinity) - (b.at ?? Infinity));
    const examples = new Map(first.map(issue => [issue.code, issue.url]));
    const links = [...examples].slice(0, 3).map(([code, url]) => `[${code}](${url})`);
    if (links.length) lines.push(`${links.join(" · ")} · /review health`);
    if (snapshot.pending.length) lines.push(`${snapshot.pending.length} cleanup suggestions · /review tidy`);
    return lines;
}

const section = {
    id: "archive-health", title: "Archive health", order: 10,
    async lines(holder: GuildHolder) {
        if (!isFeatureOn(holder, "archiveHealth")) return [];
        const snapshot = readHealth(holder);
        if (!snapshot) {
            requestHealthScan(holder);
            return ["Checking the archive…"];
        }
        return healthSummary(snapshot);
    },
};
// Keep the shared review board for actionable work. The full summary remains in the digest.
registerBoardSection({...section,async lines(holder) {
    if(!isFeatureOn(holder,"archiveHealth")) return [];
    const snapshot=readHealth(holder);
    if(!snapshot) {requestHealthScan(holder);return [];}
    if(!snapshot.issues.length && !snapshot.pending.length) return [];
    const summary=healthSummary(snapshot);
    return snapshot.issues.length?summary:summary.slice(1);
}});
registerDigestSection(section);
