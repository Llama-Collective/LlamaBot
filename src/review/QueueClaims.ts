import { button, canIllustrate, page as renderPage, type Page } from "../ui/Design.js";
import { pageBounds, pageControls } from "../ui/Pagination.js";
import { beginTool, type ToolInteraction, type ToolFields } from "../interaction/ToolInput.js";
import {
    ActionRowBuilder, MessageFlags, StringSelectMenuBuilder, type AnySelectMenuInteraction, type ButtonInteraction,
    type SlashCommandSubcommandBuilder,
} from "discord.js";
import { bare, codec } from "../components/CustomIds.js";
import type { Button } from "../interface/Button.js";
import { GuildConfigs } from "../config/GuildConfigs.js";
import { BotStateConfigs } from "../features/BotState.js";
import { acceptsAssignments } from "./AssignmentAvailability.js";
import { isFeatureOn } from "../features/Features.js";
import type { GuildHolder } from "../GuildHolder.js";
import { answerEphemeral } from "../interaction/Reply.js";
import type { Menu } from "../interface/Menu.js";
import { isEditor } from "../permissions/Permissions.js";
import { isStaff } from "./BoardMessage.js";
import { collectRows } from "./BoardRows.js";
import { boardRows, isStuck, waited, type BoardRow } from "./ReviewBoard.js";
import { submissionTurn } from "./TurnSnapshot.js";

export async function claimReview(holder: GuildHolder, actor: string, value: string) {
    const [id, revision, stamp] = value.split("/");
    const stale = "That draft or its assignment changed. Open /review queue again.";
    const valid = /^\d{17,20}$/.test(id) && /^\d{17,20}$/.test(revision) && /^none:\d+$/.test(stamp);
    const submission = valid && await holder.getSubmissionsManager().getSubmission(id);
    if (!submission) return stale;
    return submission.run(async () => {
        const turn = await submissionTurn(submission);
        if (submission.getRevisionsManager().getCurrentRevision()?.id !== revision ||
            (turn.turn !== "reviewers" && turn.turn !== "editor")) return stale;
        const outcome = await holder.getEditorRotation().change(submission, {
            action: "claim", by: actor, expected: stamp, expectedDraft: revision, manage: false,
        });
        return `${outcome}\n[Open the submission](https://discord.com/channels/${holder.getGuildId()}/${id})`;
    });
}

/** Claim the draft shown on the private queue, checking the target again after entering its work queue. */
export class QueueClaimMenu implements Menu<void> {
    readonly customId = bare("review-claim");
    readonly queuesTarget = true;
    getID() { return this.customId.id; }
    getBuilder(rows: readonly BoardRow[], now = Date.now()) {
        const menu = new StringSelectMenuBuilder().setCustomId(this.customId.write()).setPlaceholder("Claim a review from this page…");
        for (const row of rows) {
            if (!row.claim || row.assignment?.id !== null || menu.options.length >= 25) continue;
            const age = waited(row.waitingSince, now);
            menu.addOptions({
                value: `${row.id}/${row.claim.revision}/${row.claim.stamp}`,
                label: `${row.category ? row.category + " · " : ""}${row.name}`.slice(0, 100) || "Unnamed",
                description: `${isStuck(row, now) ? "Stuck · " : ""}${age ? age + " · " : ""}${row.line}`.slice(0, 100),
            });
        }
        return menu;
    }

    async execute(holder: GuildHolder, interaction: AnySelectMenuInteraction) {
        if (!isFeatureOn(holder, "editorAssignments") || !isEditor(interaction, holder)) {
            return answerEphemeral(interaction, "Only an editor can claim a review when assignments are enabled.");
        }
        await interaction.deferUpdate();
        const result = await claimReview(holder, interaction.user.id, interaction.values[0] ?? "");
        await interaction.editReply({ content: result, embeds: [], components: [], allowedMentions: { parse: [] } });
    }
}

export function claimControls(holder: GuildHolder, interaction: ToolInteraction,
    shown: readonly BoardRow[], authors: ReadonlyMap<string, string[]>, now: number) {
    if (!isFeatureOn(holder, "editorAssignments") || !isEditor(interaction, holder)) return [];
    const eligible = shown.filter(row => row.claim && !authors.get(row.id)?.includes(interaction.user.id));
    if (!eligible.length) return [];
    const menu = new QueueClaimMenu().getBuilder(eligible, now);
    return menu.options.length ? [new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(menu)] : [];
}

type Workload = { id: string; limit: number | null; open: number; waiting: number; changed: number; unseen: number; stuck: number };

/** Report a pause without exposing the editor's contact preference or changing the saved cap. */
export async function teamLimits(holder:GuildHolder,ids:Iterable<string>) {
    const limits={...holder.getBotState().getConfig(BotStateConfigs.EDITOR_CAPACITY)};
    for (const id of ids) if (!(await acceptsAssignments(holder,id))) limits[id]=0;
    return limits;
}

export function workloads(ids: readonly string[], rows: readonly BoardRow[], limits: Record<string, number>, now: number): Workload[] {
    const byEditor = new Map<string, Workload>();
    for (const id of ids) byEditor.set(id, { id, limit: limits[id] ?? null, open: 0, waiting: 0, changed: 0, unseen: 0, stuck: 0 });
    for (const row of rows) {
        const load = row.assignment?.id && byEditor.get(row.assignment.id);
        if (!load) continue;
        load.open++;
        if (row.turn === "author") load.waiting++;
        else if (row.assignment?.seen === "changed") load.changed++;
        else if (row.assignment?.seen === "new") load.unseen++;
        if (isStuck(row, now)) load.stuck++;
    }
    return [...byEditor.values()].sort((a, b) => b.stuck - a.stuck || (b.open - b.waiting) - (a.open - a.waiting)
        || b.open - a.open || a.id.localeCompare(b.id));
}

type WorkloadRequest = { page: number; category?: string };
const workloadId = codec<WorkloadRequest>("workload-page", request => [String(request.page), request.category ?? ""], args =>
    args.length === 2 && /^[1-9]\d{0,8}$/.test(args[0]) && /^[\w-]{0,32}$/.test(args[1])
        ? { page: Number(args[0]), category: args[1] || undefined } : null);

export function workloadPage(loads: Workload[], unassigned: number, automatic: boolean, number: number, category?: string): Page {
    const { page, pages, start, end } = pageBounds(loads.length, 15, number);
    const available = loads.filter(item => item.limit === null || item.limit > item.open);
    return {
        title: category ? `Editor workload · ${category}` : "Editor workload", icon: "workload", tone: unassigned && !available.length ? "waiting" : "teal",
        description: loads.length ? `**${unassigned}** unassigned  ·  **${available.length}** with room\nAutomatic assignment is ${automatic ? "on" : "off"}.` : "No editors in the configured roles.",
        sections: loads.slice(start, end).map(load => {
            const usage = load.limit ? `${load.open}/${load.limit}` : String(load.open);
            const state = load.limit === 0 ? "Paused" : load.limit && load.open >= load.limit ? "Full" : "";
            const detail = [state, load.stuck && `${load.stuck} overdue`,load.waiting && `${load.waiting} with author`,
                load.changed && `${load.changed} changed`, load.unseen && `${load.unseen} unread`].filter(Boolean);
            return {text:[`**<@${load.id}>**  ·  ${usage} open`,...detail].join("  ·  ")};
        }),
        controls: pageControls(page, pages, page => workloadId.write({ page, category })),
        footer: [pages > 1 ? `Page ${page} of ${pages}` : "", "Open reviews include those waiting for the author."].filter(Boolean).join("  ·  "),
    };
}

export const workloadCommand = {
    name: "workload",
    build: (sub: SlashCommandSubcommandBuilder) => sub.setDescription("See the team's review workload, capacity and changed drafts")
        .addIntegerOption(option => option.setName("page").setDescription("Page of editors").setMinValue(1)),
    async run(holder: GuildHolder, interaction: ToolInteraction, options: ToolFields) {
        return showWorkload(holder, interaction, { page: options.getInteger("page") ?? 1 });
    },
};

async function showWorkload(holder: GuildHolder, interaction: ToolInteraction, { page, category }: WorkloadRequest, update = false) {
    if (!isFeatureOn(holder, "editorAssignments") || !isStaff(interaction, holder)) {
        return answerEphemeral(interaction, "The workload view is for this archive's staff.");
    }
    if (update && interaction.isButton() && interaction.message.flags.has(MessageFlags.Ephemeral)) await interaction.deferUpdate();
    else await beginTool(interaction);
    const now = Date.now();
    const { rows } = await collectRows(holder, now);
    const visible = category ? rows.filter(row => row.category?.toUpperCase() === category.toUpperCase()) : rows;
    const members = await holder.getEditorRotation().roster();
    const limits = await teamLimits(holder, members.keys());
    const loads = workloads([...members.keys()], visible, limits, now);
    const unassigned = boardRows(visible, "unassigned", null, now).length;
    const automatic = holder.getConfigManager().getConfig(GuildConfigs.EDITOR_ROTATION_ENABLED);
    await interaction.editReply(await renderPage(workloadPage(loads, unassigned, automatic, page, category), canIllustrate(interaction.appPermissions)));
}

export class WorkloadPageButton implements Button<WorkloadRequest> {
    readonly queuesTarget = true;
    readonly customId = workloadId;
    getID() { return this.customId.id; }
    getBuilder(value: WorkloadRequest, label: string) { return button(workloadId.write(value), label); }
    execute(holder: GuildHolder, interaction: ButtonInteraction, value: WorkloadRequest) {
        return showWorkload(holder, interaction, value, true);
    }
}
