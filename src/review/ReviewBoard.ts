import type { Turn } from "./TurnState.js";
import { assignmentLine, type AssignmentView } from "./AssignmentRules.js";

/**
 * The staff review board's content (plan §11.6.2, decisions 29, 74; flag reviewBoard), pure: from one row per open
 * submission to the board's text, the `/review queue` filters and the weekly digest's numbers. Every submission whose
 * turn is not the author's is listed, oldest wait first; one waiting 7 days or more is stuck and shown at the top.
 * Nothing here pings anyone: the board is an embed in a staff channel, and mentions in embeds never notify.
 */

export const STUCK_MS = 7 * 86_400_000;

export type BoardSuggestion = { id: string; kind: string; text: string; evidence: string };

export type BoardRow = {
    id: string;
    name: string;
    url: string;
    category?: string;
    /** The draft and assignment state offered in the private queue's claim menu. */
    claim?: { revision: string; stamp: string };
    turn: Turn;
    /** The panel's "what happens next" line. */
    line: string;
    waitingSince: number | null;
    /** Whether it needs endorsements (for the backlog). */
    needsEndorsement: boolean;
    /** Everyone who took part: endorsers, the assigned editor, people who gave feedback or looked. */
    involved: readonly string[];
    /** Someone other than its authors has endorsed it, given feedback or looked at it. */
    reviewed: boolean;
    assignment?: AssignmentView;
    suggestions: readonly BoardSuggestion[];
};

export type BoardFilter = "all" | "mine" | "never" | "assigned" | "unassigned";

/** The rows the board lists, in its order: stuck first, then by the longest wait. */
export function boardRows(rows: readonly BoardRow[], filter: BoardFilter, viewer: string | null, now: number): BoardRow[] {
    return rows
        .filter(row => {
            if (filter === "assigned") return viewer !== null && row.assignment?.id === viewer;
            if (row.turn !== "reviewers" && row.turn !== "editor") return false;
            if (filter === "unassigned") return row.assignment?.id === null;
            if (filter === "mine") return viewer !== null && row.involved.includes(viewer);
            if (filter === "never") return !row.reviewed;
            return true;
        })
        .sort((a, b) => {
            const stuckA = isStuck(a, now), stuckB = isStuck(b, now);
            if (stuckA !== stuckB) return stuckA ? -1 : 1;
            if (filter === "assigned" && (a.turn === "author") !== (b.turn === "author")) return a.turn === "author" ? 1 : -1;
            return (a.waitingSince ?? now) - (b.waitingSince ?? now);
        });
}

export function isStuck(row: BoardRow, now: number): boolean {
    return (row.turn === "reviewers" || row.turn === "editor") && row.waitingSince !== null && now - row.waitingSince >= STUCK_MS;
}

/** "3 days", "5 hours", "just now". */
export function waited(since: number | null, now: number): string {
    if (since === null) return "";
    const days = Math.floor((now - since) / 86_400_000);
    if (days >= 1) return `${days} day${days === 1 ? "" : "s"}`;
    const hours = Math.floor((now - since) / 3_600_000);
    return hours >= 1 ? `${hours} hour${hours === 1 ? "" : "s"}` : "just now";
}

export function rowLine(row: BoardRow, now: number): string {
    const name = row.name.replace(/[[\]]/g, "").slice(0, 80) || "Unnamed";
    const wait = waited(row.waitingSince, now);
    const assignment = row.assignment ? ` · ${assignmentLine(row.assignment)}` : "";
    const line = row.line.length <= 140 ? row.line : `${row.line.slice(0, 139)}…`;
    const category = row.category ? `${row.category} · ` : "";
    return `• ${category}[${name}](${row.url}) · ${line}${wait ? ` · ${wait}` : ""}${assignment}`;
}

/** The board's sections as Markdown lines, cut to fit an embed (4,096 characters). */
export function boardText(rows: readonly BoardRow[], filter: BoardFilter, viewer: string | null, now: number, extra: readonly { title: string; lines: string[] }[] = [], limit = 4000, unassignedTotal?: number): string {
    const listed = boardRows(rows, filter, viewer, now);
    const groups: [string, BoardRow[]][] = [
        ["Stuck (waiting 7 days or more)", listed.filter(row => isStuck(row, now))],
        ["Waiting on reviewers", listed.filter(row => !isStuck(row, now) && row.turn === "reviewers")],
        ["Waiting on an editor", listed.filter(row => !isStuck(row, now) && row.turn === "editor")],
        ["Waiting on the author", listed.filter(row => !isStuck(row, now) && row.turn === "author")],
    ];
    const out: string[] = [];
    let shown = 0;
    const sectionLines = extra.flatMap(section => [`**${section.title}**`, ...section.lines]);
    const reserved = Math.min(Math.floor(limit / 3), sectionLines.join("\n").length + (sectionLines.length ? 1 : 0));
    let available = limit - reserved;
    let used = 0;
    const push = (line: string): boolean => {
        if (used + line.length + 40 > available) return false;
        out.push(line);
        used += line.length + 1;
        return true;
    };
    if (listed.length === 0) push(filter === "all" ? "Nothing is waiting on reviewers or editors." : "Nothing matches.");
    if (filter === "all" && listed.some(row => row.assignment)) {
        const unassigned = unassignedTotal ?? listed.filter(row => row.assignment?.id === null).length;
        push(`${unassigned} unassigned · /review queue filter:assigned for your reviews`);
    }
    for (const [title, group] of groups) {
        if (group.length === 0) continue;
        if (!push(`**${title}**`)) break;
        for (const row of group) {
            if (!push(rowLine(row, now))) break;
            shown++;
        }
    }
    if (shown < listed.length) {
        const more = `and ${listed.length - shown} more`;
        out.push(more);
        used += more.length + 1;
    }
    const suggestions = listed.flatMap(row => row.suggestions.map(suggestion => ({ row, suggestion })));
    if (filter === "all") {
        const all = rows.flatMap(row => row.suggestions.map(suggestion => ({ row, suggestion })));
        if (all.length > 0 && push(`**Suggestions to decide (${all.length})**`)) {
            for (const { row, suggestion } of all) {
                if (!push(`• ${row.name.replace(/[[\]]/g, "").slice(0, 60)}: ${suggestion.text}`)) break;
            }
        }
    } else if (suggestions.length > 0) {
        push(`${suggestions.length} suggestion${suggestions.length === 1 ? "" : "s"} to decide on the board`);
    }
    available = limit;
    for (const line of sectionLines) if (!push(line)) break;
    return out.join("\n");
}

/** The median of the numbers, or null for none. */
export function median(values: readonly number[]): number | null {
    if (values.length === 0) return null;
    const sorted = [...values].sort((a, b) => a - b);
    const middle = Math.floor(sorted.length / 2);
    return sorted.length % 2 === 1 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

export type DigestNumbers = {
    /** Submissions waiting on endorsements, and their median wait (ms). */
    backlog: number;
    medianWait: number | null;
    stuck: number;
    /** The three waiting longest. */
    oldest: BoardRow[];
};

export function digestNumbers(rows: readonly BoardRow[], now: number): DigestNumbers {
    const waiting = boardRows(rows, "all", null, now);
    const backlog = waiting.filter(row => row.needsEndorsement);
    return {
        backlog: backlog.length,
        medianWait: median(backlog.flatMap(row => row.waitingSince === null ? [] : [now - row.waitingSince])),
        stuck: waiting.filter(row => isStuck(row, now)).length,
        oldest: [...waiting].filter(row => row.waitingSince !== null).sort((a, b) => a.waitingSince! - b.waitingSince!).slice(0, 3),
    };
}

/** What a reviewer's own digest lists: the waiting submissions they have not endorsed and did not write. */
export function waitingOn(rows: readonly BoardRow[], reviewer: string, endorsedBy: (row: BoardRow) => readonly string[], authoredBy: (row: BoardRow) => readonly string[], now: number): BoardRow[] {
    return boardRows(rows, "all", null, now).filter(row => {
        if (authoredBy(row).includes(reviewer)) return false;
        if (row.assignment?.id === reviewer) return true;
        return row.turn === "reviewers" && !endorsedBy(row).includes(reviewer);
    }).sort((a, b) => Number(b.assignment?.id === reviewer) - Number(a.assignment?.id === reviewer));
}
