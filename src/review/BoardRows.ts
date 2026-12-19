import fs from "fs/promises";
import path from "path";
import type { Snowflake } from "discord.js";
import type { GuildHolder } from "../GuildHolder.js";
import { isFeatureOn } from "../features/Features.js";
import type { Submission } from "../submissions/Submission.js";
import { SubmissionConfigs } from "../submissions/SubmissionConfigs.js";
import { SubmissionStatus } from "../submissions/SubmissionStatus.js";
import type { BoardRow } from "./ReviewBoard.js";
import { readTurnSnapshot } from "./TurnSnapshot.js";
import { deriveTurn, type TurnSnapshot } from "./TurnState.js";

/**
 * The review board's rows (§11.6.2): one per open submission, from the same turn the panel shows. Loading every
 * submission to learn which are open would be slow and would push the open ones out of the submissions cache, so the
 * status is read from each `submission.json` directly (read only) and remembered with the file's modification time;
 * only open submissions are loaded.
 */

const CLOSED: readonly string[] = [SubmissionStatus.ACCEPTED, SubmissionStatus.REJECTED, SubmissionStatus.RETRACTED];

type Known = { mtimeMs: number; open: boolean };
const knownStatus = new Map<string, Map<string, Known>>();

/** The ids of the guild's submissions that are not accepted, rejected or retracted. */
export async function openSubmissionIds(holder: GuildHolder): Promise<Snowflake[]> {
    const folder = path.join(holder.getGuildFolder(), "submissions");
    const known = knownStatus.get(holder.getGuildId()) ?? new Map<string, Known>();
    knownStatus.set(holder.getGuildId(), known);
    const ids = await holder.getSubmissionsManager().getSubmissionsList();
    const open: Snowflake[] = [];
    for (const id of ids) {
        const file = path.join(folder, id, "submission.json");
        const stat = await fs.stat(file).catch(() => null);
        if (!stat) continue;
        let entry = known.get(id);
        if (!entry || entry.mtimeMs !== stat.mtimeMs) {
            const status = await fs.readFile(file, "utf-8").then(text => (JSON.parse(text) as { status?: string }).status).catch(() => undefined);
            if (!status) continue;
            entry = { mtimeMs: stat.mtimeMs, open: !CLOSED.includes(status) };
            known.set(id, entry);
        }
        if (entry.open) open.push(id);
    }
    for (const id of known.keys()) if (!ids.includes(id)) known.delete(id);
    return open;
}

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
        waitingSince: turn.waitingSince,
        needsEndorsement: snapshot.endorsementsRequired > snapshot.endorsersGiven.length && snapshot.missingSettings.length === 0 && snapshot.currentRevision !== null,
        involved,
        reviewed,
        suggestions: config.getConfig(SubmissionConfigs.STAFF_SUGGESTIONS).filter(entry => entry.state === "open"
            && (entry.kind !== "relation" || isFeatureOn(submission.getGuildHolder(), "archiveHealth")))
            .map(entry => ({ id: entry.id, kind: entry.kind, text: entry.text, evidence: entry.evidence })),
    };
}

/** Rows for every open submission, with its endorsers and authors for the reviewers' own digests. */
export async function collectRows(holder: GuildHolder, now = Date.now()): Promise<{ rows: BoardRow[]; endorsers: Map<string, string[]>; authors: Map<string, string[]> }> {
    const rows: BoardRow[] = [];
    const endorsers = new Map<string, string[]>();
    const authors = new Map<string, string[]>();
    for (const id of await openSubmissionIds(holder)) {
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
