import { escapeMarkdown } from "discord.js";
import type { ArchiveEntryData } from "../archive/ArchiveEntry.js";
import type { ArchiveChannelReference } from "../archive/RepositoryConfigs.js";
import type { FeedbackItem } from "../submissions/SubmissionState.js";
import { isAttachmentViewable } from "../utils/attachments/AttachmentKinds.js";
import { externalLinks, type LinkChecks } from "./LinkChecks.js";
import { entryVersionRange, recordsText, type VersionRange } from "./VersionRange.js";

export const ISSUE_NAMES = {
    report: "Reported problems",
    dead: "Broken links",
    missing: "Possible missing files",
    broken: "Broken designs",
    untested: "Untested designs",
    retest: "Retest after an update",
} as const;

export type IssueKind = keyof typeof ISSUE_NAMES;
export type Issue = {
    kind: IssueKind; id: string; code: string; url: string; detail: string;
    reportId?: string; at?: number;
};

type Change =
    | { kind: "version"; range: VersionRange }
    | { kind: "section" | "tag"; from: string; to: string }
    | { kind: "dictionary"; term: string; examples: string[]; definition: string };

export type Tidy = Change & { entryId: string; code: string; updatedAt: number; url?: string };

export type EntryFacts = {
    entry: ArchiveEntryData;
    channel: ArchiveChannelReference;
    comments: readonly string[];
    reports: readonly FeedbackItem[];
    recordAt: number | null;
};

export function entryText(facts: EntryFacts): string {
    const links = facts.entry.attachments.filter(file => !file.canDownload).map(file => file.url);
    return [recordsText(facts.entry.records), ...facts.comments, ...links].join("\n");
}

/** Only a post that describes an actual device is a missing-build candidate. */
function missingBuild(entry: ArchiveEntryData, channel: ArchiveChannelReference): boolean {
    if (entry.attachments.length) return false;
    const context = `${channel.name} ${channel.category} ${entry.name}`;
    if (/\b(?:guides?|documents?|tutorials?|references?|resources?|glossary|concepts?|theory)\b/i.test(context)) return false;
    return /\b(?:machines?|devices?|sorters?|loaders?|unloaders?|farms?|circuits?|cages?|adders?|decoders?|builds?)\b/i.test(context)
        || ["speed", "input", "output", "rates"].some(section => !!entry.records[section]);
}

export function inspectEntry(facts: EntryFacts, checks: LinkChecks, release: { since: number; version: string }): Issue[] {
    const { entry, channel, reports, recordAt } = facts;
    const issues: Issue[] = [];
    const base = { id: entry.id, code: entry.code, url: entry.post?.threadURL ?? "" };
    for (const report of reports) {
        if (report.state === "open") issues.push({ ...base, kind: "report", detail: report.text, reportId: report.id, at: report.at });
    }
    const text = entryText(facts);
    for (const link of externalLinks(text)) {
        if (checks[link]?.misses >= 2) issues.push({ ...base, kind: "dead", detail: link.slice(0, 200) });
    }
    if (missingBuild(entry, channel)) issues.push({ ...base, kind: "missing", detail: entry.name });
    for (const tag of entry.tags) {
        const name = tag.name.toLowerCase();
        if (name === "untested" || name === "broken") issues.push({ ...base, kind: name, detail: entry.name });
    }
    const claims = ["input", "output", "speed", "rates", "compatibility", "versions"].filter(key => !!entry.records[key]);
    const testable = recordAt !== null || (claims.length && entry.attachments.some(isAttachmentViewable));
    if (testable && (recordAt ?? entry.updatedAt ?? entry.archivedAt) < release.since) {
        const what = recordAt !== null ? "Crea record" : claims.join(", ");
        issues.push({ ...base, kind: "retest", detail: `${what} predates Java ${release.version}` });
    }
    return issues;
}

function normalized(key: string): string {
    return key.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
}

function tagGroup(name: string): string {
    const key = normalized(name);
    return key === "testedfunctional" || key === "testedandfunctional" ? "functional" : key;
}

/** A single unambiguous destination, never overwriting an existing section or inventing a forum tag. */
export function tidyEntry(entry: ArchiveEntryData, sections: readonly string[], preferredTags: readonly string[], offeredTags: readonly string[]): Tidy[] {
    const base = { entryId: entry.id, code: entry.code, updatedAt: entry.updatedAt, url: entry.post?.threadURL };
    const changes: Tidy[] = [];
    const range = entryVersionRange(entry.records);
    if (range && JSON.stringify(range) !== JSON.stringify(entry.versionRange)) changes.push({ ...base, kind: "version", range });
    for (const from of Object.keys(entry.records)) {
        if (sections.includes(from)) continue;
        const candidates = sections.filter(name => normalized(name) === normalized(from));
        const to = candidates[0];
        if (candidates.length !== 1 || Object.hasOwn(entry.records, to)) continue;
        if (Object.keys(entry.records).filter(key => normalized(key) === normalized(to)).length > 1) continue;
        changes.push({ ...base, kind: "section", from, to });
    }
    for (const { name: from } of entry.tags) {
        if (preferredTags.includes(from)) continue;
        const targets = preferredTags.filter(name => tagGroup(name) === tagGroup(from) && offeredTags.includes(name));
        if (targets.length === 1) changes.push({ ...base, kind: "tag", from, to: targets[0] });
    }
    return changes;
}

/** Repeated technical terms, deduplicated per entry. Ignore post codes, file formats and existing dictionary terms. */
export function dictionaryCandidates(entries: readonly { code: string; text: string }[], known: ReadonlySet<string>): Map<string, string[]> {
    const occurrences = new Map<string, Set<string>>();
    for (const { code, text } of entries) {
        for (const [term] of text.replace(/https?:\/\/\S+/ig, "").matchAll(/\b[A-Z]{2,8}\b/g)) {
            if (known.has(term.toLowerCase()) || /^(?:PNG|ZIP|PDF|MP|URL|GIF|JPG|MC|AI|TODO|NOTE|NBT|ID|TBD)$/.test(term)) continue;
            const codes = occurrences.get(term) ?? new Set();
            codes.add(code);
            occurrences.set(term, codes);
        }
    }
    const candidates = [...occurrences.entries()].filter(([, codes]) => codes.size >= 3).sort((a, b) => b[1].size - a[1].size);
    return new Map(candidates.map(([term, codes]) => [term, [...codes].slice(0, 5)]));
}

/** A decision is only good for the same edit of the same published entry. */
export function tidyKey(change: Tidy): string {
    if (change.kind === "dictionary") return `dictionary/${change.term}`;
    const detail = change.kind === "version" ? change.range : [change.from, change.to];
    return JSON.stringify([change.entryId, change.updatedAt, change.kind, detail]);
}

export function tidyText(change: Tidy): string {
    if (change.kind === "dictionary") {
        return `**${change.term}** · Submit for dictionary review\n${escapeMarkdown(change.definition)}\n-# Seen in ${change.examples.join(", ")}`;
    }
    const code = change.url && /^https:\/\/discord\.com\/channels\/\d+\/\d+(?:\/\d+)?$/.test(change.url)
        ? `[${change.code}](<${change.url}>)` : change.code;
    if (change.kind === "version") {
        const { source, min, max, exact, tested } = change.range;
        const text = tested ? `tested in ${tested}` : exact ? `${exact} only`
            : min && max ? `${min} through ${max}` : min ? `${min} or later` : `${max} or earlier`;
        return `**${code}** · Version filter\nIndex ${source} as **${text}**. The post text stays unchanged.`;
    }
    const title = change.kind === "tag" ? "Change tag" : "Rename section";
    return `**${code}** · ${title} in draft\n${escapeMarkdown(change.from)} → ${escapeMarkdown(change.to)}`;
}
