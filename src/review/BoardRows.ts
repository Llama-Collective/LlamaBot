import type { GuildHolder } from "../GuildHolder.js";
import { isFeatureOn } from "../features/Features.js";
import type { Submission } from "../submissions/Submission.js";
import { SubmissionConfigs } from "../submissions/SubmissionConfigs.js";
import { openSubmissions } from "./OpenSubmissions.js";
import { assignmentView } from "./AssignmentRules.js";
import type { BoardRow } from "./ReviewBoard.js";
import { readTurnSnapshot } from "./TurnSnapshot.js";
import { deriveTurn, type TurnSnapshot } from "./TurnState.js";

/** One submission's row. */
function boardRow(submission: Submission, snapshot: TurnSnapshot): BoardRow {
    const config = submission.getConfigManager();
    const turn = deriveTurn(snapshot);
    const authors = new Set(snapshot.authors);
    const assigned = config.getConfig(SubmissionConfigs.ASSIGNED_EDITOR);
    const feedbackBy = config.getConfig(SubmissionConfigs.FEEDBACK).map(item => item.authorId);
    const lookers = Object.keys(snapshot.lastLooked);
    const involved = [...new Set([...snapshot.endorsersGiven, ...(assigned ? [assigned] : []), ...feedbackBy, ...lookers])];
    const reviewed = snapshot.endorsersGiven.length > 0 || [...feedbackBy, ...lookers].some(id => !authors.has(id) && id !== submission.getGuildHolder().getBot().client.user?.id);
    return {
        id: submission.getId(),
        name: config.getConfig(SubmissionConfigs.NAME) || "Unnamed",
        url: config.getConfig(SubmissionConfigs.SUBMISSION_THREAD_URL) || `https://discord.com/channels/${submission.getGuildHolder().getGuildId()}/${submission.getId()}`,
        turn: turn.turn,
        line: turn.line,
        assignment: isFeatureOn(submission.getGuildHolder(), "editorAssignments")
            ? assignmentView(assigned, config.getConfig(SubmissionConfigs.EDITOR_HISTORY), snapshot.lastLooked, snapshot.currentRevision?.id ?? null)
            : undefined,
        waitingSince: turn.waitingSince,
        needsEndorsement: snapshot.endorsementsRequired > snapshot.endorsersGiven.length && snapshot.missingSettings.length === 0 && snapshot.currentRevision !== null,
        involved,
        reviewed,
        suggestions: config.getConfig(SubmissionConfigs.STAFF_SUGGESTIONS).filter(entry => entry.state === "open"
            && (!entry.payload.revisionId || entry.payload.revisionId === snapshot.currentRevision?.id)
            && (entry.kind !== "relation" || isFeatureOn(submission.getGuildHolder(), "archiveHealth")))
            .map(entry => ({ id: entry.id, kind: entry.kind, text: entry.text, evidence: entry.evidence })),
    };
}

/** Rows for every open submission, with its endorsers and authors for the reviewers' own digests. */
export async function collectRows(holder: GuildHolder, now = Date.now()): Promise<{ rows: BoardRow[]; endorsers: Map<string, string[]>; authors: Map<string, string[]> }> {
    const rows: BoardRow[] = [];
    const endorsers = new Map<string, string[]>();
    const authors = new Map<string, string[]>();
    for (const { id } of await openSubmissions(holder)) {
        const submission = await holder.getSubmissionsManager().getSubmission(id).catch(() => null);
        if (!submission) continue;
        try {
            const snapshot = await readTurnSnapshot(submission, now);
            rows.push(boardRow(submission, snapshot));
            endorsers.set(id, [...snapshot.endorsersGiven]);
            authors.set(id, [...snapshot.authors]);
        } catch (error) {
            console.error(`Review board: could not read submission ${id}:`, error);
        }
    }
    return { rows, endorsers, authors };
}
