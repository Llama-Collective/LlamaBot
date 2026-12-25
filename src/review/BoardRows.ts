import { currentJob } from "../staff/Jobs.js";
import type { GuildHolder } from "../GuildHolder.js";
import { feedbackFor } from "../agent/FeedbackAccess.js";
import { isFeatureOn } from "../features/Features.js";
import type { Submission } from "../submissions/Submission.js";
import { SubmissionConfigs } from "../submissions/SubmissionConfigs.js";
import { openSubmissions } from "./OpenSubmissions.js";
import { assignmentStamp, assignmentView } from "./AssignmentRules.js";
import type { BoardRow } from "./ReviewBoard.js";
import { readTurnSnapshot } from "./TurnSnapshot.js";
import { deriveTurn, type TurnSnapshot } from "./TurnState.js";
import { reviewPreview } from "./ReviewPreview.js";
import { RESTJSONErrorCodes } from "discord.js";

/** One submission's row. */
function boardRow(submission: Submission, snapshot: TurnSnapshot, categories: ReadonlyMap<string, string>, previews: boolean): BoardRow {
    const config = submission.getConfigManager();
    const turn = deriveTurn(snapshot);
    const authors = new Set(snapshot.authors);
    const assigned = config.getConfig(SubmissionConfigs.ASSIGNED_EDITOR);
    const history = config.getConfig(SubmissionConfigs.EDITOR_HISTORY);
    const assignments = isFeatureOn(submission.getGuildHolder(), "editorAssignments");
    const feedbackBy = feedbackFor(submission).map(item => item.authorId);
    const lookers = Object.keys(snapshot.lastLooked);
    const involved = [...new Set([...snapshot.endorsersGiven, ...(assigned ? [assigned] : []), ...feedbackBy, ...lookers])];
    const reviewed = snapshot.endorsersGiven.length > 0 || [...feedbackBy, ...lookers].some(id => !authors.has(id) && id !== submission.getGuildHolder().getBot().client.user?.id);
    return {
        id: submission.getId(),
        category: categories.get(config.getConfig(SubmissionConfigs.ARCHIVE_CHANNEL_ID)),
        claim: assignments && !assigned && snapshot.currentRevision && (turn.turn === "reviewers" || turn.turn === "editor")
            ? { revision: snapshot.currentRevision.id, stamp: assignmentStamp(assigned, history) } : undefined,
        name: config.getConfig(SubmissionConfigs.NAME) || "Unnamed",
        preview: previews ? reviewPreview(submission, snapshot) : undefined,
        url: config.getConfig(SubmissionConfigs.SUBMISSION_THREAD_URL) || `https://discord.com/channels/${submission.getGuildHolder().getGuildId()}/${submission.getId()}`,
        turn: turn.turn,
        line: turn.line,
        assignment: assignments
            ? assignmentView(assigned, history, snapshot.lastLooked, snapshot.currentRevision?.id ?? null, snapshot.reviewChange?.at)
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
export async function collectRows(holder: GuildHolder, now = Date.now(), previews = false): Promise<{ rows: BoardRow[]; endorsers: Map<string, string[]>; authors: Map<string, string[]> }> {
    const rows: BoardRow[] = [];
    const endorsers = new Map<string, string[]>();
    const authors = new Map<string, string[]>();
    const open = await openSubmissions(holder);
    if (!open.length) return { rows, endorsers, authors };
    const channels = await holder.getRepositoryManager().getChannelReferences().catch(error => {
        console.error("Could not load archive category labels for the board:", error);
        return [];
    });
    const categories = new Map(channels.map(channel => [channel.id, channel.code]));
    for (const [index, { id }] of open.entries()) {
        currentJob(holder)?.progress("Reading review queue", index, open.length);
        const submission = await holder.getSubmissionsManager().getSubmission(id).catch(() => null);
        if (!submission) continue;
        try {
            const snapshot = await readTurnSnapshot(submission, now, true);
            rows.push(boardRow(submission, snapshot, categories, previews));
            endorsers.set(id, [...snapshot.endorsersGiven]);
            authors.set(id, [...snapshot.authors]);
        } catch (error) {
            if ((error as { code?: number })?.code === RESTJSONErrorCodes.UnknownChannel) continue;
            console.error(`Review board: could not read submission ${id}:`, error);
        }
    }
    currentJob(holder)?.checkpoint();
    return { rows, endorsers, authors };
}
