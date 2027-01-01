import type { SubmissionRecords } from "../utils/MarkdownUtils.js";
import { safeEnd } from "../review/MessagePacking.js";
import { oneLine, recordText, tokens } from "./AgentRules.js";

type Delta = { section: string; before: string; after: string };
export type DraftChanges = { sections: Delta[]; omitted: number };

function text(value: string) {
    return value
        .replace(/https?:\/\/[^\s<>]+/gi, "[link]")
        .replace(/<[@#][!&]?\d+>/g, "[mention]")
        .replace(/\s+/g, " ")
        .trim();
}

/** Retain just enough common text for context, even for an edit at the end of a very long section. */
function changedPart(section: string, before: string, after: string): Delta {
    let left = 0,
        right = 0;
    while (left < before.length && left < after.length && before[left] === after[left]) left++;
    const shorter = Math.min(before.length, after.length);
    while (right < shorter - left && before.at(-1 - right) === after.at(-1 - right)) right++;
    const start = safeEnd(before, Math.max(0, left - 100));
    function excerpt(value: string) {
        const end = safeEnd(value, Math.min(value.length, start + 750, value.length - right + 100));
        return (start ? "…" : "") + value.slice(start, end) + (end < value.length ? "…" : "");
    }
    return { section: section.slice(0, 80), before: excerpt(before), after: excerpt(after) };
}

/** Temporary input to the existing proofreading call. No private request, attachment grants or old draft file. */
export function draftChanges(before: SubmissionRecords, after: SubmissionRecords): DraftChanges {
    const sections: Delta[] = [];
    let omitted = 0;
    for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
        if (JSON.stringify(before[key]) === JSON.stringify(after[key])) continue;
        if (sections.length === 4) {
            omitted++;
            continue;
        }
        const was = before[key] === undefined ? "" : text(recordText(before[key]));
        const next = after[key] === undefined ? "" : text(recordText(after[key]));
        sections.push(changedPart(key, was, next));
    }
    return { sections, omitted };
}

/** The notice is useful immediately, even when the archive has exhausted its model budget. */
export function addedSentence(changes: DraftChanges) {
    if (changes.sections.length !== 1) return;
    const { before, after } = changes.sections[0];
    if (!after.startsWith(before) || (before && !/[.!?]$/.test(before))) return;
    const sentence = after.slice(before.length).trim().replace(/[.]$/, "");
    if (!sentence || sentence.length > 96 || !/^[\p{L}\p{N} ,’'()–+-]+$/u.test(sentence)) return;
    return `added “${sentence}”`;
}

/** A short past-tense clause follows the editor's name. Invalid or speculative answers leave the first line alone. */
export function reviewSummary(value: string, changes: DraftChanges): string | undefined {
    // Make clear the editor added information to the post, not blocks to the build.
    const trimmed = value.trim().replace(/^added +that +(?=\S)/i, "added info that ");
    if (
        trimmed.length > 120 ||
        trimmed.split(/\s+/).length > 18 ||
        /[\u0000-\u001f<@>\x60\[\]{}|]|https?:|www\.|discord\.gg/i.test(trimmed)
    )
        return;
    if (/[\u202a-\u202e\u2066-\u2069]|\b[\w-]+\.(?:com|net|org|io|gg|dev|app)\b/i.test(trimmed)) return;
    const line = oneLine(trimmed, 18);
    if (
        !line ||
        /^(?:updated|changed|edited|revised|modified) (?:the )?(?:draft[’']s )?(?:draft|description|text|post|wording|content|section)$/i.test(
            line
        )
    )
        return;
    const evidence = changes.sections.map((s) => s.before + " " + s.after).join(" ");
    const facts = new Set(tokens(evidence).map((t) => t.text));
    const words = tokens(line);
    if (
        /\b(?:verified|tested|passed|approved|endorsed|published)\b/i.test(line) &&
        !/\b(?:verified|tested|passed|approved|endorsed|published)\b/i.test(changes.sections.map((s) => s.after).join(" "))
    )
        return;
    const common = new Set([
        "the",
        "has",
        "was",
        "and",
        "are",
        "for",
        "with",
        "that",
        "then",
        "when",
        "this",
        "from",
        "into",
        "its",
        "not",
        "how",
        "new",
        "now",
        "will",
        "can",
        "but",
    ]);
    if (
        words.some((t) => t.kind === "number" && !facts.has(t.text)) ||
        !words.some(
            (t) => facts.has(t.text) && (t.kind === "number" || (t.kind === "word" && t.text.length >= 3 && !common.has(t.text)))
        )
    )
        return;
    return line.charAt(0).toLowerCase() + line.slice(1);
}
