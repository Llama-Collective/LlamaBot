import { createHash } from "node:crypto";
import type { SubmissionRecords } from "../utils/MarkdownUtils.js";

/**
 * The mechanical side of AI-drafted announcements (plan §11.8, decisions 32, 82–84): what changed, worked out from the
 * data and never from the model, and the checks a draft must pass before anyone sees it. "No invented facts": the
 * draft must name exactly the sections that changed, and must carry a rebuild note whenever the files changed.
 */

/** What changed between the published entry and the submission now. */
export type ChangeFacts = {
    /** No published entry yet: the announcement introduces it. */
    readonly isNew: boolean;
    /** Sections whose text changed, was added or was removed. */
    readonly sections: readonly string[];
    /** Files added, removed or replaced (by content hash where known, else by name). */
    readonly filesAdded: readonly string[];
    readonly filesRemoved: readonly string[];
    readonly filesReplaced: readonly string[];
    readonly authorsChanged: boolean;
    readonly tagsChanged: boolean;
    readonly imagesChanged: boolean;
    readonly nameChanged: boolean;
};

export type FileFacts = { readonly name: string; readonly hash?: string };

export function filesChanged(facts: ChangeFacts): boolean {
    return facts.filesAdded.length + facts.filesRemoved.length + facts.filesReplaced.length > 0;
}

/** Whether there is anything at all to announce. */
export function anythingChanged(facts: ChangeFacts): boolean {
    return facts.isNew || facts.sections.length > 0 || filesChanged(facts) || facts.authorsChanged || facts.tagsChanged || facts.imagesChanged || facts.nameChanged;
}

/** Sections that differ between two versions of the text. */
export function changedSections(before: SubmissionRecords, after: SubmissionRecords): string[] {
    const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
    return [...keys].filter(key => JSON.stringify(before[key] ?? null) !== JSON.stringify(after[key] ?? null)).sort();
}

/** Files compared by name: same name with another hash is replaced; otherwise added or removed. */
export function compareFiles(before: readonly FileFacts[], after: readonly FileFacts[]): { added: string[]; removed: string[]; replaced: string[] } {
    const was = new Map(before.map(file => [file.name, file.hash]));
    const is = new Map(after.map(file => [file.name, file.hash]));
    const added = [...is.keys()].filter(name => !was.has(name)).sort();
    const removed = [...was.keys()].filter(name => !is.has(name)).sort();
    const replaced = [...is.keys()].filter(name => was.has(name) && (was.get(name) ?? null) !== (is.get(name) ?? null)).sort();
    return { added, removed, replaced };
}

/** A digest of the facts: a draft made for other facts is stale. */
export function factsBasis(facts: ChangeFacts, revisionId: string | null, metadata?: unknown): string {
    return createHash("sha256").update(JSON.stringify({ facts, revisionId, metadata })).digest("hex").slice(0, 16);
}

export type DraftAnswer = {
    readonly title: string;
    readonly body: string;
    readonly size: "major" | "minor" | "trivial";
    /** The sections the draft says changed. */
    readonly sectionsMentioned: readonly string[];
};

/** What is wrong with a draft, empty when it may be shown. */
export function checkDraft(draft: DraftAnswer, facts: ChangeFacts): string[] {
    const problems: string[] = [];
    const said = new Set(draft.sectionsMentioned);
    const real = new Set(facts.sections);
    const invented = [...said].filter(section => !real.has(section));
    const missed = [...real].filter(section => !said.has(section));
    if (invented.length) problems.push(`names sections that did not change: ${invented.join(", ")}`);
    if (missed.length) problems.push(`leaves out sections that changed: ${missed.join(", ")}`);
    if (draft.title.trim().length === 0) problems.push("has no title");
    if (filesChanged(facts) && !/rebuild/i.test(draft.body)) problems.push("the files changed but it has no rebuild note");
    if (filesChanged(facts) && draft.size === "trivial") problems.push("the files changed, so it is not trivial");
    if (facts.isNew && draft.size === "trivial") problems.push("a new entry is never trivial");
    return problems;
}

/** The size the data allows: files, a new entry or a name change are at least major; the model may only go up. */
export function minimumSize(facts: ChangeFacts): DraftAnswer["size"] {
    if (facts.isNew || filesChanged(facts) || facts.nameChanged) return "major";
    if (facts.sections.length > 0 || facts.authorsChanged) return "minor";
    return "trivial";
}

/** A factual fallback when no draft passes: what changed, in one line, as the bot always said it. */
export function factualTitle(code: string, facts: ChangeFacts): string {
    if (facts.isNew) return `${code}: added to the archive`;
    const parts: string[] = [];
    if (facts.sections.length) parts.push(`updated ${facts.sections.slice(0, 3).map(name => name.replaceAll("-", " ")).join(", ")}${facts.sections.length > 3 ? " and more" : ""}`);
    if (filesChanged(facts)) parts.push("updated files");
    if (facts.authorsChanged) parts.push("updated authors");
    if (facts.tagsChanged) parts.push("updated tags");
    if (facts.imagesChanged) parts.push("updated images");
    if (facts.nameChanged) parts.push("renamed");
    return `${code}: ${parts.length ? parts.join(", ") : "updated"}`;
}

/** Text cut to a Discord field's limit at a word boundary. */
export function fit(text: string, max: number): string {
    if (text.length <= max) return text;
    const cut = text.slice(0, max - 1);
    const space = cut.lastIndexOf(" ");
    return `${space > max * 0.6 ? cut.slice(0, space) : cut}…`;
}
