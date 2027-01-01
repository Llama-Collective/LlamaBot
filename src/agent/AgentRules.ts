import type { JSONSchema7 } from "json-schema";
import type { NestedListItem, SubmissionRecord, SubmissionRecords } from "../utils/MarkdownUtils.js";

/**
 * The submission agent's checks (plan §11.5 guardrails, decisions 68, 78, 79), kept pure so they are unit-tested: what
 * the model answers is never trusted, only what passes these. A pick names something that really exists (a mentioned
 * user, a file in the starter message, a channel and a tag the archive offers); an edit stays inside the archive's
 * schema; a fix applied without asking changes nothing but spelling, case, punctuation and whitespace.
 */

// ----- Trivial changes (decision 79) -----

/** Words whose change turns a sentence around: a fix never touches them. */
const NEGATIONS = new Set(["not", "no", "never", "nor", "none", "dont", "cant", "wont", "isnt", "doesnt", "didnt", "cannot", "without", "arent", "wasnt", "werent", "shouldnt", "wouldnt", "couldnt", "hasnt", "havent"]);

const URL_PATTERN = /https?:\/\/[^\s<>()[\]]+/gi;
const TOKEN_PATTERN = /\u0000URL(\d+)\u0000|\d+(?:[.,:]\d+)*|[\p{L}\p{M}]+(?:['’][\p{L}\p{M}]+)*|[+<>=%~±×–]/gu;

type Token = { readonly kind: "word" | "number" | "symbol" | "url"; readonly text: string };

/** The tokens of a text that carry meaning: words (case and apostrophes aside), numbers, signs and links. */
export function tokens(text: string): Token[] {
    const urls: string[] = [];
    const masked = text.normalize("NFKC")
        .replace(URL_PATTERN, url => ` \u0000URL${urls.push(url.replace(/[.,;:!?'"]+$/, "")) - 1}\u0000 `)
        .replace(/(\d)\s*[-–—]\s*(?=\d)/g, "$1 – ");
    const out: Token[] = [];
    for (const match of masked.matchAll(TOKEN_PATTERN)) {
        if (match[1] !== undefined) out.push({ kind: "url", text: urls[Number(match[1])] });
        else if (/^\d/.test(match[0])) out.push({ kind: "number", text: match[0] });
        else if (/^[\p{L}\p{M}]/u.test(match[0])) out.push({ kind: "word", text: match[0].toLowerCase().replace(/['’]/g, "") });
        else out.push({ kind: "symbol", text: match[0] });
    }
    return out;
}

/** Optimal string alignment distance (edits, adjacent swaps counted once). */
export function editDistance(a: string, b: string): number {
    const rows = a.length + 1, cols = b.length + 1;
    const d: number[][] = Array.from({ length: rows }, (_, i) => Array.from({ length: cols }, (_, j) => (i === 0 ? j : j === 0 ? i : 0)));
    for (let i = 1; i < rows; i++) {
        for (let j = 1; j < cols; j++) {
            const cost = a[i - 1] === b[j - 1] ? 0 : 1;
            d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost);
            if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
        }
    }
    return d[a.length][b.length];
}

/** Two links that are the same place: identical, or http made https, or a trailing slash. */
function sameLink(a: string, b: string): boolean {
    const norm = (url: string) => url.replace(/^http:\/\//i, "https://").replace(/\/$/, "");
    return norm(a) === norm(b);
}

/** Whether `b` is a spelling fix of `a`: a small edit for its length, never on short words or negations. */
export function isSpellingFix(a: string, b: string): boolean {
    if (a === b) return true;
    if (NEGATIONS.has(a) || NEGATIONS.has(b)) return false;
    const n = Math.max(a.length, b.length);
    if (n <= 2) return false;
    if (n === 3) return a.length === 3 && b.length === 3 && editDistance(a, b) === 1 && [...a].sort().join("") === [...b].sort().join("");
    return editDistance(a, b) <= (n <= 7 ? 1 : 2);
}

/** 0 when the tokens are the same, 1 when one is a fix of the other, Infinity otherwise. */
function tokenCost(a: Token, b: Token): number {
    if (a.kind !== b.kind) return Infinity;
    if (a.kind === "url") return a.text === b.text ? 0 : sameLink(a.text, b.text) ? 1 : Infinity;
    if (a.text === b.text) return 0;
    return a.kind === "word" && isSpellingFix(a.text, b.text) ? 1 : Infinity;
}

/** Splits and joins ("a lot" for "alot") within this many words of each other. */
const BAND = 8;

/**
 * The fewest word-level fixes that turn `before` into `after`, or Infinity when no alignment of fixes does: each word
 * is kept, respelt, or split or joined with its neighbour; none is added or removed.
 */
export function fixesBetween(before: readonly Token[], after: readonly Token[]): number {
    const n = before.length, m = after.length;
    if (Math.abs(n - m) > BAND) return Infinity;
    const width = 2 * BAND + 1;
    const dp: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(width).fill(Infinity));
    const at = (i: number, j: number) => (i < 0 || j < 0 || Math.abs(i - j) > BAND ? Infinity : dp[i][j - i + BAND]);
    dp[0][BAND] = 0;
    const joinable = (t: Token) => t.kind === "word";
    for (let i = 0; i <= n; i++) {
        for (let j = Math.max(0, i - BAND); j <= Math.min(m, i + BAND); j++) {
            if (i === 0 && j === 0) continue;
            let best = Infinity;
            if (i > 0 && j > 0) best = Math.min(best, at(i - 1, j - 1) + tokenCost(before[i - 1], after[j - 1]));
            if (i > 0 && j > 1 && joinable(before[i - 1]) && joinable(after[j - 1]) && joinable(after[j - 2])
                && before[i - 1].text === after[j - 2].text + after[j - 1].text) best = Math.min(best, at(i - 1, j - 2) + 1);
            if (i > 1 && j > 0 && joinable(after[j - 1]) && joinable(before[i - 1]) && joinable(before[i - 2])
                && after[j - 1].text === before[i - 2].text + before[i - 1].text) best = Math.min(best, at(i - 2, j - 1) + 1);
            dp[i][j - i + BAND] = best;
        }
    }
    return at(n, m);
}

/** A record's text, list items and nested titles in order. */
export function recordText(record: SubmissionRecord): string {
    if (typeof record === "string") return record;
    const parts: string[] = [];
    const walk = (items: readonly (string | NestedListItem)[]) => {
        for (const item of items) {
            if (typeof item === "string") parts.push(item);
            else { parts.push(item.title); walk(item.items); }
        }
    };
    walk(record);
    return parts.join("\n");
}

/**
 * Whether `after` differs from `before` only by formatting, typo and link fixes (decision 79): the same sections, each
 * keeping its kind (text or list); per section the same words apart from case, punctuation, whitespace and spelling
 * within a small edit distance (splits and joins of a word included), the same numbers, signs and links (http made
 * https aside), no word added or removed, and at most one word in five respelt.
 */
export function isTrivialChange(before: SubmissionRecords, after: SubmissionRecords): boolean {
    const keys = Object.keys(before);
    if (keys.length !== Object.keys(after).length) return false;
    for (const key of keys) {
        const was = before[key], is = after[key];
        if (is === undefined) return false;
        if (typeof was !== typeof is || Array.isArray(was) !== Array.isArray(is)) return false;
        const a = tokens(recordText(was)), b = tokens(recordText(is));
        const fixes = fixesBetween(a, b);
        if (!Number.isFinite(fixes)) return false;
        if (fixes > Math.max(3, Math.ceil(a.length / 5))) return false;
    }
    return true;
}

// ----- Edits (§11.3 B) -----

/** One section as the model gives it back: text for a text section, items for a list section. */
export type SectionAnswer = {
    readonly key: string;
    readonly text: string | null;
    readonly items: readonly { readonly text: string; readonly subitems: readonly string[] }[] | null;
    readonly remove: boolean;
};

/** Text sections and list items longer than this are refused (a draft message holds 4,096 characters). */
export const SECTION_MAX = 4000;
export const ITEMS_MAX = 50;

function schemaProperty(schema: JSONSchema7, key: string): JSONSchema7 | null {
    if (!Object.prototype.hasOwnProperty.call(schema.properties ?? {}, key)) return null;
    const prop = schema.properties![key];
    return typeof prop === "object" ? prop : null;
}

function cleanText(text: string): string {
    return text.replace(/\r\n/g, "\n").trim();
}

/**
 * The records after the model's sections are applied to `current`, and the keys that changed; null when nothing valid
 * changes. A section is dropped unless its key is one of the schema's, it has the schema's kind (text for "string",
 * items for "array", each item text with optional sub-items, as the post's lists are), it fits, and a removal is of an
 * optional section. A nested item keeps the numbering of the item it replaces.
 */
export function validateEditAnswer(sections: readonly SectionAnswer[], schema: JSONSchema7, current: SubmissionRecords): { records: SubmissionRecords; changed: string[] } | null {
    const records: SubmissionRecords = { ...current };
    const seen = new Set<string>();
    const required = new Set(schema.required ?? []);
    for (const section of sections) {
        if (seen.has(section.key)) continue;
        const prop = schemaProperty(schema, section.key);
        if (!prop) continue;
        seen.add(section.key);
        if (section.remove) {
            if (!required.has(section.key)) delete records[section.key];
            continue;
        }
        if (prop.type === "string") {
            if (section.text === null || section.items !== null) continue;
            const text = cleanText(section.text);
            if (text.length === 0 || text.length > SECTION_MAX) continue;
            records[section.key] = text;
        } else if (prop.type === "array") {
            if (section.items === null || section.text !== null) continue;
            const was = Array.isArray(current[section.key]) ? current[section.key] as (string | NestedListItem)[] : [];
            const items: (string | NestedListItem)[] = [];
            for (const item of section.items.slice(0, ITEMS_MAX)) {
                const title = cleanText(item.text);
                if (title.length === 0) continue;
                const subitems = item.subitems.map(cleanText).filter(sub => sub.length > 0);
                if (subitems.length === 0) { items.push(title); continue; }
                const old = was.find((entry): entry is NestedListItem => typeof entry === "object" && entry.title === title);
                items.push({ title, isOrdered: old?.isOrdered ?? false, items: subitems });
            }
            if (items.length === 0 && (required.has(section.key) || (prop.minItems ?? 0) > 0)) continue;
            if (recordText(items).length > SECTION_MAX) continue;
            records[section.key] = items;
        }
    }
    const keys = new Set([...Object.keys(current), ...Object.keys(records)]);
    const changed = [...keys].filter(key => JSON.stringify(current[key]) !== JSON.stringify(records[key]));
    return changed.length > 0 ? { records, changed } : null;
}

/** The records as the model reads them: text sections as text, lists as items with their sub-items. */
export function sectionsForModel(records: SubmissionRecords): Record<string, string | { text: string; subitems: string[] }[]> {
    const out: Record<string, string | { text: string; subitems: string[] }[]> = {};
    for (const [key, value] of Object.entries(records)) {
        out[key] = typeof value === "string" ? value : value.map(item => typeof item === "string"
            ? { text: item, subitems: [] }
            : { text: item.title, subitems: item.items.map(sub => typeof sub === "string" ? sub : recordText([sub])) });
    }
    return out;
}

/** A line-by-line diff: kept lines with two spaces, removed with "- ", added with "+ ". */
export function lineDiff(before: string, after: string): string[] {
    const a = before.split("\n"), b = after.split("\n");
    const lcs: number[][] = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
    for (let i = a.length - 1; i >= 0; i--) {
        for (let j = b.length - 1; j >= 0; j--) {
            lcs[i][j] = a[i] === b[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
        }
    }
    const out: string[] = [];
    let i = 0, j = 0;
    while (i < a.length || j < b.length) {
        if (i < a.length && j < b.length && a[i] === b[j]) { out.push(`  ${a[i]}`); i++; j++; }
        else if (j < b.length && (i >= a.length || lcs[i][j + 1] >= lcs[i + 1][j])) { out.push(`+ ${b[j]}`); j++; }
        else { out.push(`- ${a[i]}`); i++; }
    }
    return out;
}

/** One short line from the model, safe to show: no mentions, one line, at most `words` words and 120 characters. */
export function oneLine(text: string, words = 12): string {
    const clean = text.replace(/<[@#][!&]?\d+>/g, "").replace(/@(everyone|here)/gi, "$1").replace(/[`*_~|]/g, "").replace(/\s+/g, " ").trim();
    const cut = clean.split(" ").slice(0, words).join(" ");
    return (cut.length > 120 ? cut.slice(0, 119) + "…" : cut).replace(/[.;:,]+$/, "");
}

// ----- The checklist (decision 78) -----

/** What really is there for the checklist: who posted and was mentioned, the starter's files, the archive's channels. */
export type ChecklistFacts = {
    readonly ownerId: string;
    readonly mentionedIds: readonly string[];
    /** The starter message's text, where a named (non-Discord) author must appear. */
    readonly text: string;
    readonly files: readonly { readonly id: string; readonly name: string; readonly image: boolean }[];
    readonly channels: readonly { readonly id: string; readonly tags: readonly { readonly id: string; readonly name: string; readonly moderated: boolean }[] }[];
};

export type ChecklistAnswer = {
    readonly authors: readonly { readonly userId: string | null; readonly name: string | null; readonly reason: string }[];
    readonly channelId: string | null;
    readonly channelReason: string;
    readonly tagIds: readonly string[];
    readonly tagsReason: string;
    readonly imageIds: readonly string[];
    readonly imagesReason: string;
    readonly attachmentIds: readonly string[];
    readonly attachmentsReason: string;
};

export type ChecklistPicks = {
    authorIds: string[];
    authorNames: string[];
    channelId: string | null;
    tags: { id: string; name: string }[];
    imageIds: string[];
    attachmentIds: string[];
    /** Why, per part present: authors, channel, tags, images, attachments. */
    reasons: Record<string, string>;
};

const AUTHORS_MAX = 10;
const NAME_MAX = 64;

function reason(text: string): string {
    return text.replace(/\s+/g, " ").trim().slice(0, 200);
}

/**
 * The model's checklist with everything that does not validate dropped: a Discord author must be the thread's owner
 * or mentioned in the starter; a named author must appear in the starter's text; the channel must be the archive's;
 * tags must be offered by that channel and not privileged; images and attachments must be files of the starter
 * message, of the right kind. Null when nothing is left.
 */
export function validateChecklistPicks(answer: ChecklistAnswer, facts: ChecklistFacts): ChecklistPicks | null {
    const picks: ChecklistPicks = { authorIds: [], authorNames: [], channelId: null, tags: [], imageIds: [], attachmentIds: [], reasons: {} };
    const known = new Set([facts.ownerId, ...facts.mentionedIds]);
    const text = facts.text.toLowerCase();
    const authorReasons: string[] = [];
    for (const author of answer.authors) {
        if (picks.authorIds.length + picks.authorNames.length >= AUTHORS_MAX) break;
        if (author.userId !== null) {
            const id = author.userId.replace(/[<@!>]/g, "");
            if (!known.has(id) || picks.authorIds.includes(id)) continue;
            picks.authorIds.push(id);
        } else if (author.name !== null) {
            const name = author.name.replace(/\s+/g, " ").trim();
            if (name.length === 0 || name.length > NAME_MAX || /[<>@`]/.test(name) || !text.includes(name.toLowerCase())) continue;
            if (picks.authorNames.some(other => other.toLowerCase() === name.toLowerCase())) continue;
            picks.authorNames.push(name);
        } else continue;
        if (author.reason) authorReasons.push(reason(author.reason));
    }
    if (picks.authorIds.length + picks.authorNames.length > 0) picks.reasons.authors = authorReasons.join("; ").slice(0, 200);

    const channel = answer.channelId !== null ? facts.channels.find(c => c.id === answer.channelId) : undefined;
    if (channel) {
        picks.channelId = channel.id;
        picks.reasons.channel = reason(answer.channelReason);
        for (const id of answer.tagIds) {
            const tag = channel.tags.find(t => t.id === id);
            if (!tag || tag.moderated || picks.tags.some(t => t.id === id) || picks.tags.length >= 5) continue;
            picks.tags.push({ id: tag.id, name: tag.name });
        }
        if (picks.tags.length > 0) picks.reasons.tags = reason(answer.tagsReason);
    }

    for (const id of answer.imageIds) {
        if (picks.imageIds.length >= 5 || picks.imageIds.includes(id)) continue;
        if (facts.files.some(file => file.id === id && file.image)) picks.imageIds.push(id);
    }
    if (picks.imageIds.length > 0) picks.reasons.images = reason(answer.imagesReason);
    for (const id of answer.attachmentIds) {
        if (picks.attachmentIds.length >= 10 || picks.attachmentIds.includes(id)) continue;
        if (facts.files.some(file => file.id === id && !file.image)) picks.attachmentIds.push(id);
    }
    if (picks.attachmentIds.length > 0) picks.reasons.attachments = reason(answer.attachmentsReason);

    const any = picks.authorIds.length + picks.authorNames.length + picks.tags.length + picks.imageIds.length + picks.attachmentIds.length > 0 || picks.channelId !== null;
    return any ? picks : null;
}

// ----- Typed requests (decision 68) -----

export type RequestFacts = {
    /** Users the message mentions, the bot left out. */
    readonly mentionedIds: readonly string[];
    readonly text: string;
    /** The post's authors by key (getAuthorKey). */
    readonly authorKeys: readonly string[];
    /** The archive's channels, and the current one's tags with whether they are privileged. */
    readonly channelIds: readonly string[];
    readonly currentChannelId: string;
    readonly tags: readonly { readonly id: string; readonly name: string; readonly moderated: boolean }[];
    readonly currentTagIds: readonly string[];
    /** Whether the person asking may set privileged tags. */
    readonly privileged: boolean;
};

export type RequestAnswer = {
    readonly addAuthors: readonly { readonly userId: string | null; readonly name: string | null }[];
    readonly removeAuthors: readonly string[];
    readonly addTags: readonly string[];
    readonly removeTags: readonly string[];
    readonly channelId: string | null;
    readonly editInstruction: string | null;
};

export type RequestPicks = {
    addAuthorIds: string[];
    addAuthorNames: string[];
    removeAuthorKeys: string[];
    addTagIds: string[];
    removeTagIds: string[];
    channelId: string | null;
    editInstruction: string | null;
};

/**
 * A typed request with what does not validate dropped: added Discord authors must be mentioned in the message, named
 * ones must appear in it; removed authors must be the post's; tags must be the current channel's (privileged ones only
 * for someone who may set them), added ones not set yet and removed ones set; the channel must be the archive's and
 * new. Null when nothing is left.
 */
export function validateTypedRequest(answer: RequestAnswer, facts: RequestFacts): RequestPicks | null {
    const picks: RequestPicks = { addAuthorIds: [], addAuthorNames: [], removeAuthorKeys: [], addTagIds: [], removeTagIds: [], channelId: null, editInstruction: null };
    const text = facts.text.toLowerCase();
    for (const author of answer.addAuthors.slice(0, AUTHORS_MAX)) {
        if (author.userId !== null) {
            const id = author.userId.replace(/[<@!>]/g, "");
            if (facts.mentionedIds.includes(id) && !facts.authorKeys.includes(`discord:${id}`) && !picks.addAuthorIds.includes(id)) picks.addAuthorIds.push(id);
        } else if (author.name !== null) {
            const name = author.name.replace(/\s+/g, " ").trim();
            if (name.length === 0 || name.length > NAME_MAX || /[<>@`]/.test(name) || !text.includes(name.toLowerCase())) continue;
            if (facts.authorKeys.includes(`unknown:${name}`) || picks.addAuthorNames.includes(name)) continue;
            picks.addAuthorNames.push(name);
        }
    }
    for (const key of answer.removeAuthors) {
        if (facts.authorKeys.includes(key) && !picks.removeAuthorKeys.includes(key)) picks.removeAuthorKeys.push(key);
    }
    const allowed = (id: string) => facts.tags.some(tag => tag.id === id && (facts.privileged || !tag.moderated));
    for (const id of answer.addTags) {
        if (allowed(id) && !facts.currentTagIds.includes(id) && !picks.addTagIds.includes(id)) picks.addTagIds.push(id);
    }
    for (const id of answer.removeTags) {
        if (allowed(id) && facts.currentTagIds.includes(id) && !picks.removeTagIds.includes(id)) picks.removeTagIds.push(id);
    }
    if (answer.channelId !== null && answer.channelId !== facts.currentChannelId && facts.channelIds.includes(answer.channelId)) picks.channelId = answer.channelId;
    const instruction = answer.editInstruction?.trim() ?? "";
    if (instruction.length > 0) picks.editInstruction = instruction.slice(0, 1000);
    const any = picks.addAuthorIds.length + picks.addAuthorNames.length + picks.removeAuthorKeys.length + picks.addTagIds.length + picks.removeTagIds.length > 0
        || picks.channelId !== null || picks.editInstruction !== null;
    return any ? picks : null;
}
