import { prepareReviewEdit } from "./ReviewChange.js";
import { SnowflakeUtil, type Snowflake } from "discord.js";
import { isFeatureOn } from "../features/Features.js";
import type { GuildHolder } from "../GuildHolder.js";
import type { Submission } from "../submissions/Submission.js";
import { SubmissionConfigs } from "../submissions/SubmissionConfigs.js";
import type { StaffSuggestion } from "../submissions/SubmissionState.js";

/**
 * What the agents suggest to staff about a submission (decisions 73, 81, 85): stored on the submission, shown only on
 * the staff review board (never in the thread), and decided there by a person. Each kind registers what accepting it
 * does; the review board (L7) calls `decideSuggestion`.
 *
 * Kinds: "move" (an off-topic run of messages to move, from the feedback batch), "tag" (a testing-status tag, from
 * the evidence), "relation" (a link to another archived entry, archive health).
 */

export type SuggestionKind = StaffSuggestion["kind"];

export type NewSuggestion = Pick<StaffSuggestion, "kind" | "text" | "evidence" | "payload">;

/** What accepting a suggestion of one kind does. Throws with a short reason, shown to the person, when it cannot. */
export type SuggestionAccept = (submission: Submission, suggestion: StaffSuggestion, decidedBy: Snowflake) => Promise<void>;

const accepters = new Map<SuggestionKind, SuggestionAccept>();

export function registerSuggestionKind(kind: SuggestionKind, accept: SuggestionAccept): void {
    accepters.set(kind, accept);
}

/** Two suggestions are the same when their kind and payload are. */
function sameSuggestion(a: Pick<StaffSuggestion, "kind" | "payload">, b: Pick<StaffSuggestion, "kind" | "payload">): boolean {
    return a.kind === b.kind && JSON.stringify(a.payload) === JSON.stringify(b.payload);
}

/**
 * Adds the suggestion unless the same one is already there (open or decided: a rejected suggestion is not made again).
 * Call inside the submission's work queue. Returns the stored suggestion, or null when it was a repeat.
 */
export function addSuggestion(submission: Submission, suggestion: NewSuggestion, now: number = Date.now()): StaffSuggestion | null {
    const config = submission.getConfigManager();
    const known = config.getConfig(SubmissionConfigs.STAFF_SUGGESTIONS) ?? [];
    if (known.some(entry => sameSuggestion(entry, suggestion))) return null;
    const stored: StaffSuggestion = { ...suggestion, id: SnowflakeUtil.generate().toString(), at: now, state: "open" };
    config.setConfig(SubmissionConfigs.STAFF_SUGGESTIONS, [...known, stored]);
    return stored;
}

export function openSuggestions(submission: Submission): StaffSuggestion[] {
    return (submission.getConfigManager().getConfig(SubmissionConfigs.STAFF_SUGGESTIONS) ?? []).filter(entry => entry.state === "open");
}

/**
 * Accepts (running the kind's action first) or rejects an open suggestion, recording who decided. Call inside the
 * submission's work queue, after checking the person is staff. Returns a reason when it could not be done.
 */
export async function decideSuggestion(submission: Submission, id: string, accept: boolean, decidedBy: Snowflake): Promise<string | null> {
    const config = submission.getConfigManager();
    const known = config.getConfig(SubmissionConfigs.STAFF_SUGGESTIONS) ?? [];
    const suggestion = known.find(entry => entry.id === id);
    if (!suggestion || suggestion.state !== "open") return "That suggestion was already decided.";
    const save = accept && suggestion.kind !== "move"
        ? prepareReviewEdit(submission, decidedBy, suggestion.kind === "tag" ? "Tags" : "Relations")
        : () => submission.save();
    if (accept) {
        const run = accepters.get(suggestion.kind);
        if (!run) return "This kind of suggestion cannot be applied here.";
        try {
            await run(submission, suggestion, decidedBy);
        } catch (error) {
            return error instanceof Error ? error.message : "It could not be applied.";
        }
    }
    const decided: StaffSuggestion = { ...suggestion, state: accept ? "accepted" : "rejected", decidedBy };
    config.setConfig(SubmissionConfigs.STAFF_SUGGESTIONS, known.map(entry => entry.id === id ? decided : entry));
    await save();
    return null;
}

/** Whether staff suggestions are made in this archive: they are shown on the review board only, so only with it. */
export function suggestionsOn(holder: GuildHolder): boolean {
    return isFeatureOn(holder, "reviewBoard");
}
