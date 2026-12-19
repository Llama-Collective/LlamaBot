import type { ReviewChange } from "../submissions/SubmissionState.js";
import { changedSince } from "./AssignmentRules.js";

/**
 * Whose turn it is on a submission (plan §11.6.2, decision 29): one state derived from what is recorded, never set by
 * hand, shown first in the panel (§11.3 F) and, later, on the staff review board. Pure: it reads a plain snapshot
 * (TurnSnapshot.ts reads one from a submission) and knows nothing of Discord, so the board and the tests can use it
 * as it is.
 */

/** The submission's status, as SubmissionStatus spells it. */
export type TurnStatus = "new" | "need_endorsement" | "waiting" | "accepted" | "rejected" | "retracted";

/** A setting every submission needs before review (SubmissionRules.hasRequiredSettings), in the panel's order. */
export type TurnSetting = "authors" | "channel" | "tags" | "images" | "attachments";

export const TURN_SETTINGS: readonly TurnSetting[] = ["authors", "channel", "tags", "images", "attachments"];

export type TurnSnapshot = {
    status: TurnStatus;
    /** Why it was rejected or retracted ("" when no reason was given). */
    statusReason: string;
    /** When the submission was started (ms). */
    createdAt: number;
    /** The settings not chosen yet, in TURN_SETTINGS order. */
    missingSettings: readonly TurnSetting[];
    onHold: boolean;
    holdReason: string;
    locked: boolean;
    lockReason: string;
    /** The endorsements that count (self-endorsements left out where the archive says so), by user id. */
    endorsersGiven: readonly string[];
    /** How many endorsements publishing needs; 0 when the archive needs none. */
    endorsementsRequired: number;
    /** The post's authors and the thread's owner, by user id: who "the author" is. */
    authors: readonly string[];
    currentRevision: { id: string; at: number; messageId?: string; description?: string } | null;
    /** Open feedback items and questions only. */
    feedback: readonly { kind: "feedback" | "question"; addressedTo: "author" | "reviewers" | string; at: number }[];
    /** Open pending changes only, each for the one person who confirms it. */
    pendingChanges: readonly { forUser: string; at: number }[];
    /** Files posted in the thread and not yet adopted or dismissed. */
    candidates: readonly { at: number }[];
    /** When each person last looked (panel visit or message), and the revision that was current then. */
    reviewChange?: ReviewChange | null;
    lastLooked: Readonly<Record<string, { at: number; revisionId: string | null }>>;
    now: number;
};

export type Turn = "author" | "reviewers" | "editor" | "none";

export type TurnState = {
    turn: Turn;
    /** The panel's top line, in plain words. */
    line: string;
    /** Since when the submission has waited on `turn` (ms), when that is known. */
    waitingSince: number | null;
    /** Everything still outstanding, one short phrase each, the line's reason first. */
    needs: string[];
};

/** "1 open question", "2 open questions". */
function count(n: number, singular: string, plural = `${singular}s`): string {
    return `${n} ${n === 1 ? singular : plural}`;
}

/** "a", "a and b", "a, b and c". */
function listWords(words: readonly string[]): string {
    if (words.length <= 1) return words.join("");
    return `${words.slice(0, -1).join(", ")} and ${words[words.length - 1]}`;
}

function earliest(times: readonly number[]): number | null {
    return times.length === 0 ? null : Math.min(...times);
}

/** The open items of one side, counted by kind, as phrases ("2 open feedback items", "1 open question"). */
function itemPhrases(items: readonly { kind: "feedback" | "question" }[], pending: number): string[] {
    const phrases: string[] = [];
    const feedback = items.filter(item => item.kind === "feedback").length;
    const questions = items.filter(item => item.kind === "question").length;
    if (feedback > 0) phrases.push(count(feedback, "open feedback item"));
    if (questions > 0) phrases.push(count(questions, "open question"));
    if (pending > 0) phrases.push(count(pending, "change to confirm", "changes to confirm"));
    return phrases;
}

/** Who must act next, and the line that says so. */
export function deriveTurn(snapshot: TurnSnapshot): TurnState {
    const authors = new Set(snapshot.authors);
    const forAuthor = (to: string) => to === "author" || authors.has(to);

    // The end states: nobody owes anything.
    if (snapshot.status === "accepted") return { turn: "none", line: "Published", waitingSince: null, needs: [] };
    if (snapshot.status === "rejected") {
        return { turn: "none", line: snapshot.statusReason ? `Rejected: ${snapshot.statusReason}` : "Rejected", waitingSince: null, needs: [] };
    }
    if (snapshot.status === "retracted") {
        return { turn: "none", line: snapshot.statusReason ? `Retracted: ${snapshot.statusReason}` : "Retracted", waitingSince: null, needs: [] };
    }

    const authorItems = snapshot.feedback.filter(item => forAuthor(item.addressedTo));
    const reviewerItems = snapshot.feedback.filter(item => !forAuthor(item.addressedTo));
    const authorPending = snapshot.pendingChanges.filter(change => authors.has(change.forUser));
    const otherPending = snapshot.pendingChanges.filter(change => !authors.has(change.forUser));
    const outstanding = Math.max(0, snapshot.endorsementsRequired - snapshot.endorsersGiven.length);
    const current = snapshot.currentRevision;
    const unseen = current === null ? 0 : snapshot.endorsersGiven.filter(id => changedSince(snapshot.lastLooked[id], current.id, snapshot.reviewChange?.at)).length;

    // Everything outstanding, whoever owes it; the line's own reason is moved to the front below.
    const needs: string[] = [];
    if (snapshot.onHold) needs.push("an editor to lift the hold");
    if (snapshot.locked) needs.push("an editor to unlock it");
    if (snapshot.missingSettings.length > 0) needs.push(`the ${listWords(snapshot.missingSettings)} chosen`);
    else if (current === null) needs.push("a first draft");
    const authorPhrases = itemPhrases(authorItems, authorPending.length);
    if (authorPhrases.length > 0) needs.push(`${listWords(authorPhrases)} for the author`);
    if (outstanding > 0) needs.push(count(outstanding, "more endorsement"));
    const reviewerPhrases = itemPhrases(reviewerItems, 0);
    if (reviewerPhrases.length > 0) needs.push(`${listWords(reviewerPhrases)} for reviewers`);
    if (otherPending.length > 0) needs.push(`${count(otherPending.length, "change")} waiting for someone to confirm`);
    if (unseen > 0) needs.push(`${count(unseen, "endorser has", "endorsers have")} not seen the latest draft`);
    if (snapshot.candidates.length > 0) needs.push(`${count(snapshot.candidates.length, "posted file")} not used in the post`);

    const first = (need: string) => [need, ...needs.filter(other => other !== need)];

    if (snapshot.onHold) {
        return { turn: "editor", line: `On hold by an editor: ${snapshot.holdReason || "no reason given"}`, waitingSince: null, needs };
    }
    if (snapshot.locked) {
        return { turn: "editor", line: `Locked by an editor: ${snapshot.lockReason || "no reason given"}`, waitingSince: null, needs };
    }
    if (snapshot.missingSettings.length > 0) {
        return {
            turn: "author",
            line: `Waiting for the author: choose the ${listWords(snapshot.missingSettings)}`,
            waitingSince: snapshot.createdAt,
            needs,
        };
    }
    if (current === null) {
        return { turn: "author", line: "Waiting for the first draft", waitingSince: snapshot.createdAt, needs };
    }
    if (authorPhrases.length > 0) {
        return {
            turn: "author",
            line: `Waiting for the author: ${listWords(authorPhrases)}`,
            waitingSince: earliest([...authorItems.map(item => item.at), ...authorPending.map(change => change.at)]),
            needs,
        };
    }
    if (outstanding > 0) {
        return {
            turn: "reviewers",
            line: `Needs ${count(outstanding, "more endorsement")} · then the author can publish`,
            waitingSince: earliest([current.at, ...reviewerItems.map(item => item.at)]),
            needs: first(count(outstanding, "more endorsement")),
        };
    }
    return { turn: "author", line: "Ready to publish: waiting for the author", waitingSince: current.at, needs: ["the author to publish", ...needs] };
}
