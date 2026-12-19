import { escapeMarkdown } from "discord.js";
import { openQueue, openWorkload } from "../staff/StaffHome.js";
import { buttons, clip, count, type Page } from "../ui/Design.js";
import { boardRows, isStuck, waited, type BoardRow } from "./ReviewBoard.js";

export type Brief = {
    rows: readonly BoardRow[]; now: number; viewer: string; assignments: boolean; staffTools: boolean;
    charter?: string; guides?: string[];
};

export function briefPage(input: Brief): Page {
    const { rows, now, viewer, assignments, staffTools } = input;
    const waiting = boardRows(rows, "all", null, now);
    const assigned = assignments ? boardRows(rows, "assigned", viewer, now) : [];
    const stuck = waiting.filter(row => isStuck(row, now));
    const available = assignments ? boardRows(rows, "unassigned", null, now) : [];
    const priority = assigned.length ? assigned : waiting;
    const detail = [
        assignments && `**${assigned.length}** assigned to you`,
        assignments && `**${available.length}** unassigned`,
        stuck.length && `**${stuck.length}** waiting a week or more`,
    ].filter(Boolean);
    const summary = priority.slice(0, 3).map(row => {
        const title = escapeMarkdown(clip(row.name.replace(/[[\]\n]/g, " "), 65));
        const label = row.turn === "author" ? "With the author" : waited(row.waitingSince,now);
        return `[${title}](<${row.url}>)${label ? "  ·  " + label : ""}`;
    });
    const links = [openQueue()];
    if (assignments) links.push(openQueue(true), openWorkload());
    const charter = input.charter?.trim();
    return {
        title: waiting.length ? `${count(waiting.length,"submission")} waiting` : "You’re caught up",
        pose: waiting.length ? "review" : "rest", tone: stuck.length ? "waiting" : "teal",
        description: waiting.length ? detail.join("  ·  ") : undefined,
        sections: [
            ...(summary.length ? [{ label: assigned.length ? "Your reviews" : "Waiting longest", text: summary.join("\n") }] : []),
            ...(charter ? [{ label: "Testing charter", text: clip(charter, 420) }] : []),
            ...(input.guides?.length ? [{ label: "Testing guides", text: `\`/guide show\`  ·  ${clip(input.guides.join(", "), 200)}` }] : []),
        ],
        controls: staffTools ? [buttons(...links)] : [],
        footer: staffTools ? undefined : "Use /review queue to open a submission.",
    };
}
