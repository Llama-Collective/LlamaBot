import { escapeMarkdown } from "discord.js";
import { clip, count } from "../ui/Design.js";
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
    /** Public details from the selected files and current draft. No user notes or private attachment grants. */
    preview?: {
        image?: string;
        designers?: string[];
        tags?: string[];
        description?: string;
        files?: string;
        draft?: string;
        checklist?: string;
        testing?: {record: string; outcomes: string};
        change?: { subject: string; at: number; url?: string };
    };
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
        .filter((row) => {
            if (filter === "assigned") return viewer !== null && row.assignment?.id === viewer;
            if (row.turn !== "reviewers" && row.turn !== "editor") return false;
            if (filter === "unassigned") return row.assignment?.id === null;
            if (filter === "mine") return viewer !== null && row.involved.includes(viewer);
            if (filter === "never") return !row.reviewed;
            return true;
        })
        .sort((a, b) => {
            const stuckA = isStuck(a, now),
                stuckB = isStuck(b, now);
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

/** Compact labels shared by the board and queue. Keep the underlying turn unchanged. */
export function reviewNeed(row: BoardRow): string {
    const text = row.line.replace(/\s+/g, " ").replace(" · then the author can publish", "").trim();
    const remaining = text.match(/^Needs (\d+) (?:more )?endorsements?$/i);
    if (remaining) return `${remaining[1]} endorsement${remaining[1] === "1" ? "" : "s"} left`;
    if (/^On hold by an editor:/.test(text)) return "On hold";
    if (/^Locked by an editor:/.test(text)) return "Locked";
    return text;
}

function boardEntry(row: BoardRow, now: number) {
    const name = escapeMarkdown(
        clip(
            row.name
                .replace(/[\[\]\r\n]+/g, " ")
                .replace(/\s+/g, " ")
                .trim() || "Untitled",
            64
        )
    );
    const category = row.category && /^[\w-]{1,12}$/.test(row.category) ? "`" + row.category + "`  " : "";
    const link = /^https:\/\/[^\s<>]{1,240}$/.test(row.url) ? `[${name}](<${row.url}>)` : name;
    const assignment = row.assignment;
    const editor = assignment?.id ? `<@${assignment.id}>` : "";
    const age = waited(row.waitingSince, now)
        .replace(/ hours?$/, "h")
        .replace(/ days?$/, "d");
    const status = assignment?.id && assignment.seen === "changed" ? "Edited" : "";
    const need = escapeMarkdown(clip(reviewNeed(row), 70));
    const detail = [need, isStuck(row, now) ? `**${age}**` : age, editor].filter(Boolean).join("  ·  ");
    return `${category}**${link}**${status ? "  ·  " + status : ""}\n${detail}`;
}

/** A short overview of the oldest work. Whole rows and links stay together. The queue keeps every page. */
export function boardText(
    rows: readonly BoardRow[],
    filter: BoardFilter,
    viewer: string | null,
    now: number,
    extra: readonly { title: string; lines: string[] }[] = [],
    limit = 4000,
    includeRows = true
): string {
    const listed = boardRows(rows, filter, viewer, now);
    const unassigned = listed.filter((row) => row.assignment?.id === null).length;
    const allOpen = unassigned > 0 && unassigned === listed.length;
    const overdue = listed.filter((row) => isStuck(row, now)).length;
    const waiting = rows.filter((row) => row.turn === "author").length;
    const total = listed.length;
    const workload = allOpen
        ? count(total, "unassigned review")
        : unassigned
          ? `${total} waiting  ·  ${unassigned} unassigned`
          : count(total, "review") + " waiting";
    const headline = total
        ? workload + (overdue ? `${unassigned ? "\n" : "  ·  "}${overdue} overdue` : "")
        : filter !== "all"
          ? "Nothing matches."
          : waiting
            ? `No reviews due. ${count(waiting, "submission")} with ${waiting === 1 ? "its author" : "authors"}.`
            : "No reviews waiting.";
    const tail: string[] = [];
    let used = 0;
    function append(value: string) {
        if (!value || value.length + used + 2 > Math.min(1050, Math.floor(limit / 3))) return false;
        used += value.length + 2;
        tail.push(value);
        return true;
    }
    if (filter === "all") {
        const suggestions = rows.flatMap((row) => row.suggestions);
        if (suggestions.length) {
            const sample = escapeMarkdown(clip(suggestions[0].text.replace(/\s+/g, " "), 110));
            append(
                "**" +
                    count(suggestions.length, "suggestion") +
                    " to review**" +
                    (suggestions.length === 1 && sample ? "\n" + sample : "")
            );
        }
        for (const section of extra) {
            const lines: string[] = [];
            for (const line of section.lines) {
                if (line.length + lines.join("\n").length > 640) break;
                lines.push(line);
            }
            if (lines.length) append(`**${clip(section.title, 80)}**\n${lines.join("\n")}`);
        }
    }
    const result = [headline];
    let shown = 0;
    for (const row of includeRows ? listed.slice(0, 6) : []) {
        const entry = boardEntry(row, now);
        if (result.join("\n\n").length + entry.length + used + 56 > limit) break;
        result.push(entry);
        shown++;
    }
    if (includeRows && shown < total) result.push(`${total - shown} more in the queue`);
    return clip([...result, ...tail].join("\n\n"), limit);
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
    const backlog = waiting.filter((row) => row.needsEndorsement);
    return {
        backlog: backlog.length,
        medianWait: median(backlog.flatMap((row) => (row.waitingSince === null ? [] : [now - row.waitingSince]))),
        stuck: waiting.filter((row) => isStuck(row, now)).length,
        oldest: [...waiting]
            .filter((row) => row.waitingSince !== null)
            .sort((a, b) => a.waitingSince! - b.waitingSince!)
            .slice(0, 3),
    };
}

/** What a reviewer's own digest lists: the waiting submissions they have not endorsed and did not write. */
export function waitingOn(
    rows: readonly BoardRow[],
    reviewer: string,
    endorsedBy: (row: BoardRow) => readonly string[],
    authoredBy: (row: BoardRow) => readonly string[],
    now: number
): BoardRow[] {
    return boardRows(rows, "all", null, now)
        .filter((row) => {
            if (authoredBy(row).includes(reviewer)) return false;
            if (row.assignment?.id === reviewer) return true;
            return row.turn === "reviewers" && !endorsedBy(row).includes(reviewer);
        })
        .sort((a, b) => Number(b.assignment?.id === reviewer) - Number(a.assignment?.id === reviewer));
}
