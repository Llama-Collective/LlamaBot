import type { GuideItem, GuideObservation } from "./GuideTypes.js";
import { PROPOSAL_LIFETIME_MS, PROPOSALS_PER_CATEGORY } from "./GuideTypes.js";

/**
 * The mechanical rules of the guides (plan §5.5), kept apart from Discord and the model so they can be tested: evidence
 * must exist, a proposal must cite evidence, must not repeat an accepted item, must not repeat a rejected one without
 * new evidence, must not change a locked one; few proposals per category; proposals expire.
 */

/** What a submission's record holds, for checking citations. */
export type RecordLookup = (submissionId: string) => { feedbackIds: ReadonlySet<string>; revisionIds: ReadonlySet<string> } | null;

/** Whether every citation of the observation exists in its submission's record (§5.5.2: no invented evidence). */
export function citationsExist(observation: Pick<GuideObservation, "submissionId" | "cites">, lookup: RecordLookup): boolean {
    const record = lookup(observation.submissionId);
    if (!record || observation.cites.length === 0) return false;
    return observation.cites.every(cite =>
        (cite.feedbackId === undefined || record.feedbackIds.has(cite.feedbackId)) &&
        (cite.revisionId === undefined || record.revisionIds.has(cite.revisionId)) &&
        (cite.feedbackId !== undefined || cite.revisionId !== undefined));
}

/** Words of a text, for comparing items regardless of case and punctuation. */
function words(text: string): Set<string> {
    return new Set(text.toLowerCase().replace(/[^a-z0-9 ]+/g, " ").split(/\s+/).filter(word => word.length > 2));
}

/** How alike two texts are, 0 to 1 (shared words over all words). */
export function similarity(a: string, b: string): number {
    const x = words(a), y = words(b);
    if (x.size === 0 || y.size === 0) return 0;
    let shared = 0;
    for (const word of x) if (y.has(word)) shared++;
    return shared / (x.size + y.size - shared);
}

export const SAME_ITEM = 0.6;

export type ProposalDraft = Pick<GuideItem, "kind" | "text" | "strength" | "scope" | "rationale" | "evidence"> & { newEvidence?: string };

/** Why a proposal is refused before it reaches anyone, or null when it may be proposed. */
export function proposalProblem(draft: ProposalDraft, items: readonly GuideItem[], observations: readonly GuideObservation[]): string | null {
    const known = new Set(observations.map(observation => observation.id));
    if (draft.evidence.length === 0) return "cites no observations";
    const unknown = draft.evidence.filter(id => !known.has(id));
    if (unknown.length) return `cites observations that do not exist: ${unknown.join(", ")}`;
    if (draft.text.trim().length < 10) return "is too short to be an item";
    for (const item of items) {
        if (item.scope.category !== draft.scope.category) continue;
        if (similarity(item.text, draft.text) < SAME_ITEM) continue;
        if (item.status === "accepted" || item.status === "proposed") return `repeats ${item.status} item ${item.id}`;
        if (item.locked) return `would change locked item ${item.id}`;
        if (item.status === "rejected") {
            const fresh = draft.evidence.filter(id => !item.evidence.includes(id));
            if (fresh.length === 0 || !draft.newEvidence) return `repeats rejected item ${item.id} without new evidence`;
        }
    }
    return null;
}

/** The proposals to keep this run: valid ones, strongest evidence first, at most a few per category. */
export function selectProposals(drafts: readonly ProposalDraft[], items: readonly GuideItem[], observations: readonly GuideObservation[]): ProposalDraft[] {
    const open = new Map<string, number>();
    for (const item of items) if (item.status === "proposed") open.set(item.scope.category, (open.get(item.scope.category) ?? 0) + 1);
    const kept: ProposalDraft[] = [];
    const ranked = drafts.filter(draft => proposalProblem(draft, [...items], observations) === null)
        .sort((a, b) => b.evidence.length - a.evidence.length || (b.strength === "must" ? 1 : 0) - (a.strength === "must" ? 1 : 0));
    for (const draft of ranked) {
        const category = draft.scope.category;
        const count = open.get(category) ?? 0;
        if (count >= PROPOSALS_PER_CATEGORY) continue;
        if (kept.some(other => other.scope.category === category && similarity(other.text, draft.text) >= SAME_ITEM)) continue;
        open.set(category, count + 1);
        kept.push(draft);
    }
    return kept;
}

/** Proposals past their time go back to being candidates; returns the ids that expired. */
export function expireProposals(items: GuideItem[], now: number): string[] {
    const expired: string[] = [];
    for (const item of items) {
        if (item.status === "proposed" && item.expiresAt !== undefined && item.expiresAt <= now) {
            item.status = "candidate";
            delete item.expiresAt;
            item.history.push({ at: now, by: "agent", action: "expired" });
            expired.push(item.id);
        }
    }
    return expired;
}

export function proposalExpiry(now: number): number {
    return now + PROPOSAL_LIFETIME_MS;
}

/** The guide people read: one category's accepted items, as Markdown (§5.5.1). */
export function renderGuide(categoryName: string, items: readonly GuideItem[]): string {
    const accepted = items.filter(item => item.status === "accepted");
    const order: GuideItem["kind"][] = ["test-set", "procedure", "check", "pitfall", "limit"];
    const titles: Record<GuideItem["kind"], string> = { "test-set": "Test sets", procedure: "Procedures", check: "Checks", pitfall: "Known pitfalls", limit: "What Crea cannot check" };
    const lines = [`# Testing guide: ${categoryName}`, ""];
    if (accepted.length === 0) lines.push("No accepted items yet.");
    for (const kind of order) {
        const ofKind = accepted.filter(item => item.kind === kind);
        if (ofKind.length === 0) continue;
        lines.push(`## ${titles[kind]}`, "");
        for (const item of ofKind) lines.push(`- **${item.strength}**: ${item.text}${item.scope.version ? ` (${item.scope.version})` : ""} <!-- ${item.id} -->`);
        lines.push("");
    }
    return lines.join("\n").trimEnd() + "\n";
}
