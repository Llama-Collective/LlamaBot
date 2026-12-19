import { MessageFlags, StringSelectMenuBuilder, type AnySelectMenuInteraction, type ButtonInteraction } from "discord.js";
import { bare, one } from "../components/CustomIds.js";
import { GuildConfigs } from "../config/GuildConfigs.js";
import { isFeatureOn } from "../features/Features.js";
import type { GuildHolder } from "../GuildHolder.js";
import type { Button } from "../interface/Button.js";
import type { Menu } from "../interface/Menu.js";
import { answerEphemeral } from "../interaction/Reply.js";
import { freshStaff } from "../staff/Access.js";
import { button, clip } from "../ui/Design.js";
import { EditorMenu, showEditors } from "./AssignmentControls.js";
import type { BoardRow } from "./ReviewBoard.js";
import { submissionTurn } from "./TurnSnapshot.js";

const choose = one("rb-assign");
const unavailable = "This review is no longer available here. Open the latest board or use /review queue.";
type Press = ButtonInteraction | AnySelectMenuInteraction;

/** Public controls can open a private choice only. The subsequent selection is bound to one
 * submission, assignment and edit, and goes through the same serialized changes as /review. */
function onBoard(holder: GuildHolder, interaction: Press) {
    const cfg = holder.getConfigManager();
    return interaction.guildId === holder.getGuildId() && !!cfg.getConfig(GuildConfigs.REVIEW_BOARD_MESSAGE_ID)
        && interaction.channelId === cfg.getConfig(GuildConfigs.REVIEW_BOARD_CHANNEL_ID)
        && isFeatureOn(holder, "reviewBoard") && isFeatureOn(holder, "editorAssignments");
}

async function target(holder: GuildHolder, interaction: Press, id: string) {
    if (!onBoard(holder, interaction) || !/^\d{17,20}$/.test(id)) return null;
    const member = await freshStaff(holder, interaction.user.id);
    if (!member) return null;
    const { resolveTarget } = await import("../staff/Target.js");
    const found = await resolveTarget(holder, { action: "editor", target: id }, id, member).catch(() => null);
    return found?.submission.getId() === id ? found : null;
}

async function openReview(holder: GuildHolder, interaction: Press, id: string) {
    const cfg = holder.getConfigManager();
    const first = cfg.getConfig(GuildConfigs.REVIEW_BOARD_MESSAGE_ID);
    const pages = cfg.getConfig(GuildConfigs.REVIEW_BOARD_PAGES);
    if (!onBoard(holder, interaction) || !first ||
        (interaction.message.id !== first && !(pages.board === first && pages.channel === interaction.channelId && pages.ids.includes(interaction.message.id)))) {
        return answerEphemeral(interaction, unavailable);
    }
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const review = await target(holder, interaction, id);
    if (review && ["editor", "reviewers"].includes((await submissionTurn(review.submission)).turn)) {
        await showEditors(holder, interaction, review.submission, {
            manage: review.manage,
            menu: (stamp, ...rest) => new BoardSelectEditor().getBuilder(`${id}/${stamp}`, ...rest),
        });
    } else await interaction.editReply({ content: unavailable });
}

export class BoardAssignButton implements Button<string> {
    readonly queuesTarget = true;
    readonly customId = one("rb-editor");
    getID() { return this.customId.id; }
    getBuilder(row: BoardRow) {
        return button(this.customId.write(row.id), row.assignment?.id ? "Manage editor" : "Assign editor");
    }
    execute(holder: GuildHolder, interaction: ButtonInteraction, id: string) {
        return openReview(holder, interaction, id);
    }
}

export class BoardSelectReview implements Menu<void> {
    readonly queuesTarget = true;
    readonly customId = bare("rb-editors");
    getID() { return this.customId.id; }
    getBuilder(rows: readonly BoardRow[]) {
        return new StringSelectMenuBuilder().setCustomId(this.customId.write()).setPlaceholder("Assign or change an editor…")
            .addOptions(rows.slice(0, 25).map(row => ({
                label: clip([row.category, row.name.replace(/\s+/g, " ").trim() || "Untitled"].filter(Boolean).join(" · "), 100),
                description: row.assignment?.id ? "Manage editor" : "Assign editor",
                value: row.id,
            })));
    }
    execute(holder: GuildHolder, interaction: AnySelectMenuInteraction) {
        return openReview(holder, interaction, interaction.values[0] ?? "");
    }
}

export class BoardSelectEditor implements Menu<string> {
    readonly customId = choose;
    readonly queuesTarget = true;
    getID() { return choose.id; }
    getBuilder(...args: Parameters<EditorMenu["getBuilder"]>) {
        return new EditorMenu().getBuilder(...args).setCustomId(choose.write(args[0]));
    }
    async execute(holder: GuildHolder, interaction: AnySelectMenuInteraction, stamp: string): Promise<void> {
        const match = /^(\d{17,20})\/((?:none|\d{17,20}):\d+)\/(\d{17,20}|none)$/.exec(stamp);
        const value = /^(?:(claim|release|handoff)|(assign|handoff):(\d{17,20}))$/.exec(interaction.values[0] ?? "");
        if (!match || !value || !interaction.message.flags.has(MessageFlags.Ephemeral)) return answerEphemeral(interaction, unavailable);
        const [, id, expected, draft] = match;
        await interaction.deferUpdate();
        const review = await target(holder, interaction, id);
        const content = review ? await review.submission.run(async () => {
            if (!onBoard(holder, interaction) || !["editor", "reviewers"].includes((await submissionTurn(review.submission)).turn)) return unavailable;
            const outcome = await holder.getEditorRotation().change(review.submission, {
                action: (value[1] || value[2]) as "assign" | "handoff" | "release" | "claim",
                by: interaction.user.id, target: value[3], manage: review.manage, expected, expectedDraft: draft === "none" ? null : draft,
            });
            return `${outcome}\n<#${id}>`;
        }) : unavailable;
        await interaction.editReply({ content, embeds: [], components: [], attachments: [], allowedMentions: { parse: [] } });
    }
}
