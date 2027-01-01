import { ButtonStyle, escapeMarkdown, MessageFlags, type ButtonInteraction } from "discord.js";
import { one } from "../components/CustomIds.js";
import { isFeatureOn } from "../features/Features.js";
import type { GuildHolder } from "../GuildHolder.js";
import { answerEphemeral } from "../interaction/Reply.js";
import { beginTool, type ToolInteraction } from "../interaction/ToolInput.js";
import type { Button } from "../interface/Button.js";
import { isEditor, isEndorser } from "../permissions/Permissions.js";
import { button, buttons, canIllustrate, clip, count, page, type Page } from "../ui/Design.js";
import { isStaff } from "./BoardMessage.js";
import { isBoardMessage } from "./BoardAssignment.js";
import { collectRows } from "./BoardRows.js";
import { renderBoardSections } from "./BoardSections.js";
import { claimReview } from "./QueueClaims.js";
import { boardRows, isStuck, reviewNeed, waited, type BoardFilter, type BoardRow } from "./ReviewBoard.js";

const queue = one("review-queue");
const titles: Record<BoardFilter, string> = {
    all: "Review queue",
    mine: "Reviews you joined",
    never: "Never reviewed",
    assigned: "My reviews",
    unassigned: "Needs an editor",
};
type Filter = { filter: BoardFilter; category?: string; number: number };
const PER_PAGE = 7;

export function queueShortcut(filter: BoardFilter, label: string, style?: ButtonStyle) {
    return button(queue.write(`page:${filter}:1:`), label, style);
}

/** Pin a voluntary claim to the exact unassigned draft shown when the button was drawn. */
export function claimButton(row: BoardRow, shared = false) {
    if (!row.claim || row.assignment?.id !== null) return;
    return button(queue.write(`claim:${row.id}/${row.claim.revision}/${row.claim.stamp}`),
        shared ? "Claim for myself" : "Claim", shared ? ButtonStyle.Primary : ButtonStyle.Secondary);
}

export function queuePage(
    rows: readonly BoardRow[],
    options: Filter,
    now: number,
    canClaim: (row: BoardRow) => boolean,
    extra: readonly { title: string; lines: string[] }[] = [],
    receipt?: string
): Page {
    const { filter, category, number } = options;
    const shown = rows.slice((number - 1) * PER_PAGE, number * PER_PAGE);
    const pages = Math.max(1, Math.ceil(rows.length / PER_PAGE));
    const nav = [];
    const go = (n: number, label: string) => button(queue.write(`page:${filter}:${n}:${category ?? ""}`), label);
    if (number > 1) nav.push(go(Math.min(number - 1, pages), "Previous"));
    if (number < pages) nav.push(go(number + 1, "Next"));
    const unassigned = rows.filter((row) => row.assignment?.id === null).length;
    const overview = [
        filter === "all" && unassigned && `${unassigned} unassigned`,
        pages > 1 && `Page ${number} of ${pages}`,
    ].filter(Boolean);
    const title = titles[filter] + (category ? `  ·  ${category}` : "");
    return {
        title,
        icon: shown.length ? "queue" : "clear",
        tone: shown.some((row) => isStuck(row, now)) ? "waiting" : "teal",
        description: [
            receipt,
            shown.length
                ? overview.join("  ·  ")
                : number > pages
                  ? "No more reviews on this page."
                  : filter === "assigned"
                    ? "You have no assigned reviews."
                    : "No submissions waiting here.",
        ]
            .filter(Boolean)
            .join("\n"),
        sections: [
            ...shown.map((row) => {
                const name = escapeMarkdown(clip(row.name.replace(/[[\]\n\r]/g, " ") || "Untitled", 64));
                const age = waited(row.waitingSince, now);
                const meta = [
                    !category && row.category,
                    age && (isStuck(row, now) ? `Waiting ${age}` : age),
                    row.assignment?.id ? `<@${row.assignment.id}>` : undefined,
                ]
                    .filter(Boolean)
                    .join("  ·  ");
                const hint = row.suggestions.length ? `  ·  ${count(row.suggestions.length, "suggestion")}` : "";
                const next = escapeMarkdown(clip(reviewNeed(row), 140));
                return {
                    text: `**[${name}](<${row.url}>)**\n${next}` + (meta || hint ? `\n-# ${meta}${hint}` : ""),
                    divide: true,
                    action: canClaim(row) ? claimButton(row) : undefined,
                };
            }),
            ...(extra.length
                ? [{ text: extra.map((section) => `**${section.title}**\n${section.lines.join("\n")}`).join("\n"), divide: true }]
                : []),
        ],
        controls: nav.length ? [buttons(...nav)] : [],
    };
}

export async function showQueue(holder: GuildHolder, interaction: ToolInteraction, options: Filter, update = false) {
    const staff = isStaff(interaction, holder);
    if (!isFeatureOn(holder, "reviewBoard") || (!staff && !isEndorser(interaction, holder))) {
        return answerEphemeral(interaction, "The review queue is for endorsers, editors and staff when enabled.");
    }
    if (["assigned", "unassigned"].includes(options.filter) && !isFeatureOn(holder, "editorAssignments"))
        return answerEphemeral(interaction, "Editor assignments are off. Open the review queue for the full list.");
    if (update && interaction.isButton() && interaction.message.flags.has(MessageFlags.Ephemeral))
        await interaction.deferUpdate();
    else await beginTool(interaction);
    const now = Date.now();
    const { rows, authors } = await collectRows(holder, now);
    const { filter, category, number } = options;
    const matching = category ? rows.filter((row) => row.category?.toUpperCase() === category) : rows;
    const listed = boardRows(matching, filter, interaction.user.id, now);
    const visible = staff ? listed : listed.map((row) => ({ ...row, suggestions: [] }));
    const section = staff && !category && filter === "all" && number === 1 ? await renderBoardSections(holder, now) : [];
    const enabled = isFeatureOn(holder, "editorAssignments") && isEditor(interaction, holder);
    const screen = queuePage(
        visible,
        options,
        now,
        (row) => enabled && !authors.get(row.id)?.includes(interaction.user.id),
        section
    );
    await interaction.editReply(await page(screen, canIllustrate(interaction.appPermissions)));
}

export class ReviewQueueButton implements Button<string> {
    readonly customId = queue;
    readonly queuesTarget = true;
    getID() {
        return queue.id;
    }
    getBuilder() {
        return queueShortcut("all", "Review queue");
    }
    async execute(holder: GuildHolder, interaction: ButtonInteraction, action: string) {
        if (action.startsWith("claim:")) {
            if (
                !isFeatureOn(holder, "reviewBoard") ||
                !isFeatureOn(holder, "editorAssignments") ||
                !isEditor(interaction, holder)
            ) {
                return answerEphemeral(interaction, "Only current editors can claim reviews.");
            }
            if (!interaction.message.flags.has(MessageFlags.Ephemeral) && !isBoardMessage(holder, interaction)) {
                return answerEphemeral(interaction, "Open the latest review board or use /review queue to claim a draft.");
            }
            await beginTool(interaction);
            const text = await claimReview(holder, interaction.user.id, action.slice(6));
            await interaction.editReply({ content: text, allowedMentions: { parse: [] } });
            return;
        }
        const match = /^page:(all|mine|never|assigned|unassigned):(\d{1,8}):([^|]{0,32})$/.exec(action);
        if (!match || Number(match[2]) < 1) return answerEphemeral(interaction, "Open /review queue for a new list.");
        await showQueue(
            holder,
            interaction,
            { filter: match[1] as BoardFilter, number: Number(match[2]), category: match[3] },
            true
        );
    }
}
