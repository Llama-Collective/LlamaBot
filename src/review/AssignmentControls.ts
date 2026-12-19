import {
    ActionRowBuilder, MessageFlags, StringSelectMenuBuilder, escapeMarkdown,
    type AnySelectMenuInteraction, type ButtonInteraction, type ChatInputCommandInteraction, type RepliableInteraction,
    type SlashCommandSubcommandBuilder,
} from "discord.js";
import { one } from "../components/CustomIds.js";
import { BotStateConfigs } from "../features/BotState.js";
import { isFeatureOn } from "../features/Features.js";
import type { GuildHolder } from "../GuildHolder.js";
import { answerEphemeral } from "../interaction/Reply.js";
import { withSubmission } from "../interaction/SubmissionGuard.js";
import type { Button } from "../interface/Button.js";
import type { Menu } from "../interface/Menu.js";
import { isAdmin, isEditor, isModerator } from "../permissions/Permissions.js";
import type { Submission } from "../submissions/Submission.js";
import { SubmissionConfigs } from "../submissions/SubmissionConfigs.js";
import { isOpenStatus } from "../submissions/SubmissionRules.js";
import type { EditorChange } from "../submissions/SubmissionState.js";
import { editorButton, editorButtonId } from "../submissions/sections/AssignmentSection.js";
import { assignmentStamp, type EditorCandidate, type EditorRequest } from "./AssignmentRules.js";
import { isStaff } from "./BoardMessage.js";
import { openSubmissions } from "./OpenSubmissions.js";

type ManualAction = Extract<EditorRequest, { manage: boolean }>["action"];
const ACTIONS = ["claim", "release", "handoff", "assign"] as const;
const ACTIVITY: Record<EditorChange["action"], string> = {
    claim: "claimed", assign: "assigned", handoff: "handed off", release: "released",
    automatic: "assigned by rotation", ineligible: "editor no longer eligible", closed: "review closed",
};

async function review(holder: GuildHolder, interaction: RepliableInteraction) {
    if (!isFeatureOn(holder, "editorAssignments") || !isStaff(interaction, holder)) {
        await answerEphemeral(interaction, "Editor assignments are available to this archive's staff when enabled.");
        return null;
    }
    return withSubmission(holder, interaction, null, { notFound: "Open a submission thread to manage its editor." });
}

function change(submission: Submission, interaction: RepliableInteraction, action: ManualAction, target?: string, note?: string, expected?: string) {
    const manage = isModerator(interaction) || isAdmin(interaction);
    // Earlier menus carried only the assignment stamp. Pin an older menu or slash command to the draft at invocation.
    const [stamp, token] = expected?.split("/") ?? [];
    const expectedDraft = token === "none" ? null : token ?? submission.getRevisionsManager().getCurrentRevision()?.id ?? null;
    return submission.getGuildHolder().getEditorRotation().change(submission, {
        action, by: interaction.user.id, target, note, manage, expected: stamp, expectedDraft,
    });
}

async function showEditors(holder: GuildHolder, interaction: ButtonInteraction | ChatInputCommandInteraction, submission: Submission) {
    const config = submission.getConfigManager();
    const current = config.getConfig(SubmissionConfigs.ASSIGNED_EDITOR);
    const history = config.getConfig(SubmissionConfigs.EDITOR_HISTORY);
    const draft = submission.getRevisionsManager().getCurrentRevision()?.id ?? "none";
    const lines = [current ? `**Assigned to <@${current}>**` : "**No editor assigned**"];
    for (const event of history.slice(-3).reverse()) {
        const actor = event.by === "bot" ? "LlamaBot" : `<@${event.by}>`;
        const note = event.note ? ` · ${escapeMarkdown(event.note).slice(0, 300)}` : "";
        const from = event.from && event.from !== event.by ? `<@${event.from}> → ` : "";
        const to = event.to ? `<@${event.to}>` : "unassigned";
        lines.push(`<t:${Math.floor(event.at / 1000)}:R> · ${actor} · ${ACTIVITY[event.action]} · ${from}${to}${note}`);
    }
    const components: ActionRowBuilder<StringSelectMenuBuilder>[] = [];
    const canChange = !current || current === interaction.user.id || isModerator(interaction) || isAdmin(interaction);
    if (current && !canChange) lines.push("The assigned editor or a moderator can hand off this review.");
    if (canChange && isOpenStatus(config.getConfig(SubmissionConfigs.STATUS))) {
        const channel = await submission.getSubmissionChannel(true);
        if (channel) {
            const choices = await holder.getEditorRotation().candidates(submission, channel);
            const mayClaim = interaction.inCachedGuild() && isEditor(interaction, holder)
                && holder.getEditorRotation().canReview(submission, channel, interaction.member);
            const others = choices.filter(choice => choice.id !== interaction.user.id || !!current);
            const menu = new EditorMenu().getBuilder(`${assignmentStamp(current, history)}/${draft}`, current, others, mayClaim);
            if (menu.options.length) components.push(new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(menu));
            if (!others.length) lines.push("No other editors are available for a handoff.");
            else lines.push("Editors are listed by open workload, then category interest and time since their last assignment.");
            if (mayClaim && !current) lines.push("Claiming volunteers you for this draft even if you have paused new assignments.");
            lines.push("Use /review editor to include a staff note. Set your limit with /review capacity.");
        }
    }
    await interaction.editReply({ content: lines.join("\n").slice(0, 1990), components, allowedMentions: { parse: [] } });
}

export class EditorButton implements Button<void> {
    readonly customId = editorButtonId;
    getID() { return this.customId.id; }
    getBuilder() { return editorButton(); }
    async execute(holder: GuildHolder, interaction: ButtonInteraction) {
        const submission = await review(holder, interaction);
        if (!submission) return;
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        await showEditors(holder, interaction, submission);
    }
}

export class EditorMenu implements Menu<string> {
    readonly customId = one("review-editor-change");
    getID() { return this.customId.id; }

    getBuilder(stamp: string, current: string, candidates: readonly EditorCandidate[], mayClaim: boolean) {
        const menu = new StringSelectMenuBuilder().setCustomId(this.customId.write(stamp)).setPlaceholder("Manage this review…");
        if (!current && mayClaim) menu.addOptions({ label: "Claim this review", value: "claim" });
        if (current) menu.addOptions({ label: "Return to the unassigned queue", value: "release" });
        if (current && candidates.length) menu.addOptions({ label: "Hand off to next available editor", value: "handoff" });
        for (const editor of candidates.slice(0, 25 - menu.options.length)) {
            const load = editor.limit === null ? String(editor.active) : `${editor.active}/${editor.limit}`;
            menu.addOptions({
                label: `${current ? "Hand off to" : "Assign"} ${editor.name}`.slice(0, 100),
                description: `${load} open${editor.interested ? " · subscribed to this category" : ""}`,
                value: `${current ? "handoff" : "assign"}:${editor.id}`,
            });
        }
        return menu;
    }

    async execute(holder: GuildHolder, interaction: AnySelectMenuInteraction, stamp: string) {
        const submission = await review(holder, interaction);
        if (!submission) return;
        const [verb, target] = (interaction.values[0] ?? "").split(":");
        const action = ACTIONS.find(name => name === verb);
        if (!action) return answerEphemeral(interaction, "Open Editor again to choose an action.");
        await interaction.deferUpdate();
        const text = await change(submission, interaction, action, target, undefined, stamp);
        await interaction.editReply({ content: text, components: [], allowedMentions: { parse: [] } });
    }
}

export const editorCommand = {
    name: "editor",
    build: (sub: SlashCommandSubcommandBuilder) => sub.setDescription("See or change the editor of this submission")
        .addStringOption(option => option.setName("action").setDescription("Show the current assignment by default")
            .addChoices(...ACTIONS.map(name => ({ name, value: name }))))
        .addUserOption(option => option.setName("editor").setDescription("Who to assign, or leave blank for the next available editor on handoff"))
        .addStringOption(option => option.setName("note").setDescription("Staff handoff note").setMaxLength(300)),
    async run(holder: GuildHolder, interaction: ChatInputCommandInteraction) {
        const submission = await review(holder, interaction);
        if (!submission) return;
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        const verb = interaction.options.getString("action");
        const action = ACTIONS.find(name => name === verb);
        if (!action) return showEditors(holder, interaction, submission);
        const target = action === "assign" || action === "handoff" ? interaction.options.getUser("editor")?.id : undefined;
        const text = await change(submission, interaction, action, target, interaction.options.getString("note") ?? undefined);
        await interaction.editReply({ content: text, allowedMentions: { parse: [] } });
    },
};

export const capacityCommand = {
    name: "capacity",
    build: (sub: SlashCommandSubcommandBuilder) => sub.setDescription("Check or set how many open reviews you can take")
        .addIntegerOption(option => option.setName("limit").setDescription("0 pauses assignments, -1 removes the limit. Omit to check your workload.").setMinValue(-1).setMaxValue(100)),
    async run(holder: GuildHolder, interaction: ChatInputCommandInteraction) {
        if (!isFeatureOn(holder, "editorAssignments") || !isEditor(interaction, holder)) {
            return answerEphemeral(interaction, "Capacity is available to editors where editor assignments are enabled.");
        }
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        const id = interaction.user.id;
        const limit = interaction.options.getInteger("limit");
        const state = holder.getBotState();
        const limits = { ...state.getConfig(BotStateConfigs.EDITOR_CAPACITY) };
        if (limit !== null) {
            if (limit < 0) delete limits[id];
            else limits[id] = limit;
            state.setConfig(BotStateConfigs.EDITOR_CAPACITY, limits);
            await state.saveConfig();
        }
        const count = (await openSubmissions(holder)).filter(item => item.editor === id).length;
        const dnc = (await holder.getUserManager().getUserData(id))?.doNotContact;
        const availability = limits[id] === 0 ? "New assignments paused." : `Limit: ${limits[id] ?? "unlimited"}.`;
        const contact = dnc ? " Automatic contact is off. Use /togglednc to rejoin rotation." : "";
        await interaction.editReply(`You have ${count} open review${count === 1 ? "" : "s"}. ${availability}${contact}\nUse /review queue filter:assigned to see your work. You can always volunteer for one eligible review, even while paused.`);
    },
};
