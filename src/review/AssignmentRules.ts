import type { Snowflake } from "discord.js";
import type { EditorChange, LastLooked } from "../submissions/SubmissionState.js";

/** Candidates have already been checked for an editor role and access to the thread. */
export type EditorCandidate = {
    id: Snowflake;
    name: string;
    active: number;
    limit: number | null;
    lastAssigned: number;
    interested: boolean;
};

export function rankEditors(candidates: readonly EditorCandidate[]): EditorCandidate[] {
    return candidates.filter(editor => editor.limit === null || editor.active < editor.limit)
        .sort((a, b) => a.active - b.active || Number(b.interested) - Number(a.interested)
            || a.lastAssigned - b.lastAssigned || a.id.localeCompare(b.id));
}

export type AssignmentView = {
    id: Snowflake | null;
    since: number | null;
    seen: "new" | "current" | "changed";
};

/** An edit can change what a reviewer must check without changing the draft's text token. */
export function changedSince(look: LastLooked[string] | undefined, revision: string | null, editedAt = 0): boolean {
    return !look || look.revisionId !== revision || look.at < editedAt;
}

export function assignmentView(id: string, history: readonly EditorChange[], looked: LastLooked, revision: string | null, editedAt?: number): AssignmentView {
    const last = history.at(-1);
    const since = last?.to === id ? last.at : null;
    const look = looked[id];
    if (!look || (since !== null && look.at < since)) return { id: id || null, since, seen: "new" };
    return { id, since, seen: changedSince(look, revision, editedAt) ? "changed" : "current" };
}

export function assignmentLine(view: AssignmentView): string {
    if (!view.id) return "No editor assigned";
    const activity = view.seen === "changed" ? "changed since last look" : view.seen === "current" ? "viewed this draft" : "awaiting first look";
    return `Editor <@${view.id}> · ${activity}`;
}

export type EditorRequest =
    | { action: "automatic" | "ineligible" | "closed"; by: "bot" }
    | { action: "claim" | "assign" | "handoff" | "release"; by: Snowflake; target?: Snowflake; note?: string;
        manage: boolean; expected?: string; expectedDraft?: Snowflake | null };

/** A private menu is valid only while the same person still has the same assignment. */
export function assignmentStamp(editor: string, history: readonly EditorChange[]): string {
    return `${editor || "none"}:${history.length}`;
}

/** Claiming is voluntary. Only the current editor or a manager can move someone else's review. */
export function assignmentProblem(request: EditorRequest, current: string, history: readonly EditorChange[]): string | null {
    if (!("manage" in request)) return null;
    if (request.expected && request.expected !== assignmentStamp(current, history)) return "The assignment changed. Open Editor again.";
    if (request.action === "claim") return current ? "This review already has an editor." : null;
    if (request.action === "release" && !current) return "This review is already unassigned.";
    if (request.action === "handoff" && !current) return "There is no current editor. Claim the review or choose an editor with Assign.";
    if (current && current !== request.by && !request.manage) return "Only its editor or a moderator can hand off this review.";
    if (request.action === "assign" && !request.target) return "Choose an editor to assign.";
    if (request.target === current) return "That editor already has this review.";
    return null;
}
