import type { GuideItem, GuideObservation } from "./GuideTypes.js";
import { appliesTo, GUIDE_KINDS, GUIDE_RUN_INTERVAL_MS, PROPOSAL_LIFETIME_MS, PROPOSALS_PER_SCOPE, scopeKey, scopesOverlap } from "./GuideTypes.js";

/**
 * The mechanical rules of the guides (plan §5.5), kept apart from Discord and the model so they can be tested: evidence
 * must exist, a proposal must cite evidence, must not repeat an accepted item, must not repeat a rejected one without
 * new evidence, must not change a locked one; few proposals per category; proposals expire.
 */

/** What a submission's record holds, for checking citations. */
export type RecordLookup = (submissionId: string) => {
    feedbackIds: ReadonlySet<string>; revisionIds: ReadonlySet<string>;
    timelines?: ReadonlySet<number>; reviewIds?: ReadonlySet<string>;
    sections?: ReadonlySet<string>;
} | null;

/** Whether every citation of the observation exists in its submission's record (§5.5.2: no invented evidence). */
export function citationsExist(observation: Pick<GuideObservation, "submissionId" | "cites">, lookup: RecordLookup): boolean {
    const record = lookup(observation.submissionId);
    if (!record || observation.cites.length === 0) return false;
    return observation.cites.every(cite =>
        (cite.feedbackId === undefined || record.feedbackIds.has(cite.feedbackId)) &&
        (cite.revisionId === undefined || record.revisionIds.has(cite.revisionId)) &&
        (cite.timeline === undefined || record.timelines?.has(cite.timeline)) &&
        (cite.reviewId === undefined || record.reviewIds?.has(cite.reviewId)) &&
        ((cite.section === undefined && cite.postCode === undefined) ||
            (!!cite.section && !!cite.postCode && record.sections?.has(`${cite.postCode}/${cite.section}`))) &&
        (cite.feedbackId !== undefined || cite.revisionId !== undefined || cite.timeline !== undefined || cite.reviewId !== undefined || !!cite.section));
}

/** Words of a text, for comparing items regardless of case and punctuation. */
function words(text: string): Set<string> {
    return new Set(text.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(word => word.length > 2));
}

/** How alike two texts are, 0 to 1 (shared words over all words). */
export function similarity(a: string, b: string): number {
    if (a.toLowerCase().trim() === b.toLowerCase().trim()) return 1;
    const x = words(a), y = words(b);
    if (x.size === 0 || y.size === 0) return 0;
    let shared = 0;
    for (const word of x) if (y.has(word)) shared++;
    return shared / (x.size + y.size - shared);
}

export const SAME_ITEM = 0.6;

export type ProposalDraft = Pick<GuideItem, "kind" | "text" | "strength" | "scope" | "rationale" | "evidence" | "newEvidence" | "conflictWith">;

/** Why a proposal is refused before it reaches anyone, or null when it may be proposed. */
export function proposalProblem(draft: ProposalDraft, items: readonly GuideItem[], observations: readonly GuideObservation[]): string | null {
    const known = new Set(observations.filter(observation => appliesTo(draft.scope, observation.category)).map(observation => observation.id));
    if (draft.evidence.length === 0) return "cites no observations";
    if (draft.evidence.length !== new Set(draft.evidence).size) return "repeats evidence";
    const unknown = draft.evidence.filter(id => !known.has(id));
    if (unknown.length) return `cites observations that do not exist: ${unknown.join(", ")}`;
    if (draft.text.trim().length < 10) return "is too short to be an item";
    if (/<@|@everyone|@here|https?:\/\//i.test([draft.text, draft.rationale, draft.newEvidence].join(" "))) return "contains a mention or link";
    if (!draft.conflictWith && draft.kind === "test-set") {
        const codes = new Set(draft.text.toUpperCase().match(/\b[A-Z]+\d+\b/g) ?? []);
        if (!observations.some(row => draft.evidence.includes(row.id) && row.cites.some(cite => cite.postCode && codes.has(cite.postCode.toUpperCase()))))
            return "a test set must name a cited archived fixture";
    }
    if (draft.conflictWith) {
        const target = items.find(item => item.id === draft.conflictWith && item.status === "accepted" &&
            scopesOverlap(item.scope, draft.scope) && observations.some(row => draft.evidence.includes(row.id) && appliesTo(item.scope, row.category)));
        if (!target) return "conflict does not refer to an accepted item that applies here";
        if (!draft.evidence.some(id => !target.evidence.includes(id))) return "conflict cites no new evidence";
        if (items.some(item => item.conflictWith === target.id &&
            (item.status === "proposed" || draft.evidence.every(id => item.evidence.includes(id))))) return "already flagged this conflict";
        return null;
    }
    for (const item of items) {
        if (!scopesOverlap(item.scope, draft.scope) || item.conflictWith) continue;
        if (similarity(item.text, draft.text) < SAME_ITEM) continue;
        if (item.status === "accepted" || item.status === "proposed") return `repeats ${item.status} item ${item.id}`;
        if (item.locked) return `would change locked item ${item.id}`;
        if (item.status === "retired") return `repeats retired item ${item.id}`;
        if (item.status === "rejected" || item.status === "candidate") {
            const lastDecision = item.history.findLast(event => event.action === "rejected" || event.action === "expired");
            const fresh = draft.evidence.filter(id => !item.evidence.includes(id) &&
                (!lastDecision || observations.some(row => row.id === id && row.at > lastDecision.at)));
            if (fresh.length === 0 || !draft.newEvidence?.trim()) return `repeats ${item.status} item ${item.id} without new evidence`;
        }
    }
    return null;
}

/** The proposals to keep this run: valid ones, strongest evidence first, at most a few per category. */
export function selectProposals(drafts: readonly ProposalDraft[], items: readonly GuideItem[], observations: readonly GuideObservation[], now = Date.now()): ProposalDraft[] {
    const open = new Map<string, number>();
    for (const item of items) {
        const recent = item.history.some(event => event.action === "proposed" && event.at > now - GUIDE_RUN_INTERVAL_MS);
        const scope = scopeKey(item.scope);
        if (item.status === "proposed" || recent) open.set(scope, (open.get(scope) ?? 0) + 1);
    }
    const kept: ProposalDraft[] = [];
    const ranked = drafts.filter(draft => proposalProblem(draft, items, observations) === null)
        .sort((a, b) => Number(!!b.conflictWith) - Number(!!a.conflictWith) ||
            b.evidence.length - a.evidence.length || Number(!!b.scope.guild) - Number(!!a.scope.guild) ||
            Number(b.strength === "must") - Number(a.strength === "must"));
    for (const draft of ranked) {
        const scope = scopeKey(draft.scope);
        const count = open.get(scope) ?? 0;
        if (count >= PROPOSALS_PER_SCOPE) continue;
        if (kept.some(other => scopesOverlap(other.scope, draft.scope) &&
            ((draft.conflictWith && draft.conflictWith === other.conflictWith) || similarity(other.text, draft.text) >= SAME_ITEM))) continue;
        open.set(scope, count + 1);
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

/** Everything lists each item once. A category includes the shared guide ahead of its local checks. */
export function acceptedGuideItems(items: readonly GuideItem[], category?: string): GuideItem[] {
    const code = category?.trim().toUpperCase();
    return items.filter(item => item.status === "accepted" && (!code || appliesTo(item.scope, code)))
        .sort((a, b) => Number(!!b.scope.guild) - Number(!!a.scope.guild) ||
            scopeKey(a.scope).localeCompare(scopeKey(b.scope)) || GUIDE_KINDS.indexOf(a.kind) - GUIDE_KINDS.indexOf(b.kind));
}

/** The guide people read: one category's accepted items, as Markdown (§5.5.1). */
export function renderGuide(categoryName: string, items: readonly GuideItem[], supplement = false): string {
    const accepted = items.filter(item => item.status === "accepted");
    const titles: Record<GuideItem["kind"], string> = { "test-set": "Test sets", procedure: "Procedures", check: "Checks", pitfall: "Known pitfalls", limit: "What Crea cannot check" };
    const lines = [`# Testing guide: ${categoryName}`, ""];
    if (supplement) lines.push("Start with the [whole-server testing guide](./server-wide.md).", "");
    if (accepted.length === 0) lines.push(supplement ? "No additional checks for this category." : "No accepted items yet.");
    for (const kind of GUIDE_KINDS) {
        const ofKind = accepted.filter(item => item.kind === kind);
        if (ofKind.length === 0) continue;
        lines.push(`## ${titles[kind]}`, "");
        for (const item of ofKind) lines.push(`- **${item.strength}**: ${item.text}${item.scope.version ? ` (${item.scope.version})` : ""} <!-- ${item.id} -->`);
        lines.push("");
    }
    return lines.join("\n").trimEnd() + "\n";
}
