import { appliesTo, type GuideItem } from "../guides/GuideTypes.js";
import { type VersionRange } from "../health/VersionRange.js";
import type { FeedbackItem } from "../submissions/SubmissionState.js";
import { cutText } from "../candidates/CandidateRules.js";
import { bare } from "../components/CustomIds.js";

/**
 * The pure parts of the pre-review (plan §11.5 item 3, decision 78's third job): which testing-guide items it may lean
 * on (accepted ones only, cited, §5.4 item 6), when it asks the author which versions they tested (decision 39), and
 * which of the model's findings are kept.
 */

/** The one version Crea simulates (decision 39: Java 26.4.1 vanilla since 2026-12-18). */
export const CREA_VERSION = "26.4.1";

export type FindingKind = "missing" | "contradiction" | "duplicate" | "style";

export type Finding = { kind: FindingKind; text: string; cite: string | null };

/** At most this many findings are kept: a review is a short list, not an essay. */
export const MAX_FINDINGS = 8;

/** The accepted items of the submission's category (and its tags, where an item names some), as cited lines. */
export function guideContext(items: readonly GuideItem[], category: string | undefined, tags: readonly string[]): { id: string; line: string }[] {
    return items
        .filter(item => item.status === "accepted" && appliesTo(item.scope, category))
        .filter(item => !item.scope.tags || item.scope.tags.length === 0 || item.scope.tags.some(tag => tags.includes(tag)))
        .map(item => {
            const accepted = [...item.history].reverse().find(entry => entry.action === "accepted" || entry.action === "added");
            const by = accepted && accepted.by !== "agent" ? `accepted by <@${accepted.by}>` : "accepted";
            return { id: item.id, line: `${item.id} (${item.kind}, ${item.strength}; ${by}): ${item.text}` };
        });
}

/**
 * Whether to ask the author which versions they tested (decision 39): the post claims a span of versions (a minimum or
 * a maximum), and Crea can speak for one only. A post naming one version, or none, is not asked.
 */
export function asksVersions(range: VersionRange | null): boolean {
    return range !== null && range.exact === undefined && (range.min !== undefined || range.max !== undefined);
}

/** The id of the version question on the feedback list: one per submission. */
export const VERSION_QUESTION_ID = "agent-versions";

/** The question as a feedback item for the authors, asked by the bot. */
export function versionQuestion(botId: string, threadId: string, range: VersionRange, now: number): FeedbackItem {
    const claimed = range.min && range.max ? `${range.min} to ${range.max}` : range.min ? `${range.min} and later` : `up to ${range.max}`;
    return {
        id: VERSION_QUESTION_ID,
        kind: "question",
        text: `The post says it works in ${claimed}. Which versions did you test it in? Crea tests Java ${CREA_VERSION} only.`,
        authorId: botId,
        messageId: threadId,
        at: now,
        addressedTo: "author",
        state: "open",
        source: "agent",
    };
}

/**
 * The findings kept: short, de-duplicated, and citing only guide items it was given or post codes in `codes` (an
 * unknown citation is dropped, keeping the finding).
 */
export function keepFindings(findings: readonly Finding[], guideIds: ReadonlySet<string>, codes: ReadonlySet<string>): Finding[] {
    const kept: Finding[] = [];
    const seen = new Set<string>();
    for (const finding of findings) {
        const text = cutText(finding.text, 240);
        if (!text || seen.has(text.toLowerCase())) continue;
        const cite = finding.cite && (guideIds.has(finding.cite) || codes.has(finding.cite.toUpperCase())) ? finding.cite : null;
        if (finding.kind === "duplicate" && (!cite || !codes.has(cite.toUpperCase()))) continue;
        seen.add(text.toLowerCase());
        kept.push({ kind: finding.kind, text, cite });
        if (kept.length >= MAX_FINDINGS) break;
    }
    return kept;
}

const KIND_MARK: Readonly<Record<FindingKind, string>> = { missing: "Missing", contradiction: "Check", duplicate: "Similar", style: "Style" };

/** "Missing: the throughput · (guide sorter-overflow)", as stored in the agent state and shown in the panel. */
export function findingLine(finding: Finding, postUrl?: string): string {
    const ref = finding.cite && postUrl ? `[${finding.cite}](${postUrl})` : finding.cite;
    return `${KIND_MARK[finding.kind]}: ${finding.text}${ref ? ` · (${ref})` : ""}`;
}

/** The panel's "Pre-review" button: the whole list, privately. Prefix `pr-`. */
export const PreReviewIds = { show: bare("pr-show") } as const;
