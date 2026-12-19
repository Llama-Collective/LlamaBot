import {
    ActionRowBuilder, EmbedBuilder, MessageFlags, StringSelectMenuBuilder, type AnySelectMenuInteraction,
    type ChatInputCommandInteraction, type SlashCommandSubcommandBuilder,
} from "discord.js";
import { bare } from "../components/CustomIds.js";
import { GuildConfigs } from "../config/GuildConfigs.js";
import { BotStateConfigs } from "../features/BotState.js";
import { isFeatureOn } from "../features/Features.js";
import type { GuildHolder } from "../GuildHolder.js";
import { answerEphemeral } from "../interaction/Reply.js";
import type { Menu } from "../interface/Menu.js";
import { isEditor } from "../permissions/Permissions.js";
import { isStaff } from "./BoardMessage.js";
import { collectRows } from "./BoardRows.js";
import { boardRows, isStuck, waited, type BoardRow } from "./ReviewBoard.js";
import { submissionTurn } from "./TurnSnapshot.js";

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
        const [id, revision, stamp] = (interaction.values[0] ?? "").split("/");
        const stale = "That draft or its assignment changed. Open /review queue again.";
        const valid = /^\d{17,20}$/.test(id) && /^\d{17,20}$/.test(revision) && /^none:\d+$/.test(stamp);
        const submission = valid && await holder.getSubmissionsManager().getSubmission(id);
        const result = submission ? await submission.run(async () => {
            const turn = await submissionTurn(submission);
            if (submission.getRevisionsManager().getCurrentRevision()?.id !== revision ||
                (turn.turn !== "reviewers" && turn.turn !== "editor")) return stale;
            const outcome = await holder.getEditorRotation().change(submission, {
                action: "claim", by: interaction.user.id, expected: stamp, expectedDraft: revision, manage: false,
            });
            return `${outcome}\n[Open the submission](https://discord.com/channels/${holder.getGuildId()}/${id})`;
        }) : stale;
        await interaction.editReply({ content: result, embeds: [], components: [], allowedMentions: { parse: [] } });
    }
}

export function claimControls(holder: GuildHolder, interaction: ChatInputCommandInteraction,
    shown: readonly BoardRow[], authors: ReadonlyMap<string, string[]>, now: number) {
    if (!isFeatureOn(holder, "editorAssignments") || !isEditor(interaction, holder)) return [];
    const eligible = shown.filter(row => row.claim && !authors.get(row.id)?.includes(interaction.user.id));
    if (!eligible.length) return [];
    const menu = new QueueClaimMenu().getBuilder(eligible, now);
    return menu.options.length ? [new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(menu)] : [];
}

type Workload = { id: string; limit: number | null; open: number; waiting: number; changed: number; unseen: number; stuck: number };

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

export const workloadCommand = {
    name: "workload",
    build: (sub: SlashCommandSubcommandBuilder) => sub.setDescription("See the team's review workload, capacity and changed drafts")
        .addIntegerOption(option => option.setName("page").setDescription("Page of editors").setMinValue(1)),
    async run(holder: GuildHolder, interaction: ChatInputCommandInteraction) {
        if (!isFeatureOn(holder, "editorAssignments") || !isStaff(interaction, holder)) {
            return answerEphemeral(interaction, "The workload view is for this archive's staff.");
        }
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        const now = Date.now();
        const { rows } = await collectRows(holder, now);
        const limits = holder.getBotState().getConfig(BotStateConfigs.EDITOR_CAPACITY);
        const members = await holder.getEditorRotation().roster();
        const loads = workloads([...members.keys()], rows, limits, now);
        const page = interaction.options.getInteger("page") ?? 1;
        const pages = Math.max(1, Math.ceil(loads.length / 15));
        const unassigned = boardRows(rows, "unassigned", null, now).length;
        const automatic = holder.getConfigManager().getConfig(GuildConfigs.EDITOR_ROTATION_ENABLED);
        const lines = [
            `**${unassigned} needing an editor** · /review queue filter:unassigned`,
            `Automatic assignment is ${automatic ? "on" : "off"}. Capacity counts all open reviews, including those waiting for their author.`,
        ];
        if (!loads.length) lines.push("No editors in the configured roles.");
        if (page > pages) lines.push("No more editors on this page.");
        for (const load of loads.slice((page - 1) * 15, page * 15)) {
            const limit = load.limit === null ? "" : load.limit === 0 ? " · paused" : ` · limit ${load.limit}${load.open >= load.limit ? " · full" : ""}`;
            const notes = [load.stuck && `${load.stuck} stuck`, load.waiting && `${load.waiting} waiting for author`,
                load.changed && `${load.changed} changed`, load.unseen && `${load.unseen} awaiting first look`].filter(Boolean);
            lines.push(`<@${load.id}> · **${load.open} open${limit}**${notes.length ? " · " + notes.join(" · ") : ""}`);
        }
        const embed = new EmbedBuilder().setTitle("Editor workload").setDescription(lines.join("\n\n"))
            .setFooter({ text: `Page ${page} of ${pages} · Use Editor in a thread to see who can take it` });
        await interaction.editReply({ embeds: [embed], allowedMentions: { parse: [] } });
    },
};
