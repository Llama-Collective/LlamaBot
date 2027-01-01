import { canIllustrate, card, clip, illustrate } from "../ui/Design.js";
import { beginTool, type ToolInteraction, type ToolFields } from "../interaction/ToolInput.js";
import {
    ActionRowBuilder, MessageFlags, StringSelectMenuBuilder, escapeMarkdown,
    type AnySelectMenuInteraction, type ButtonInteraction, type RepliableInteraction,
    type SlashCommandSubcommandBuilder,
} from "discord.js";
import { one } from "../components/CustomIds.js";
import { capacityOf, setCapacity } from "../preferences/Preferences.js";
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

export async function showEditors(holder: GuildHolder, interaction: ToolInteraction | AnySelectMenuInteraction, submission: Submission,
    board?: { manage: boolean; menu: EditorMenu["getBuilder"] }) {
    const config = submission.getConfigManager();
    const current = config.getConfig(SubmissionConfigs.ASSIGNED_EDITOR);
    const history = config.getConfig(SubmissionConfigs.EDITOR_HISTORY);
    const draft = submission.getRevisionsManager().getCurrentRevision()?.id ?? "none";
    const lines = [current ? `Assigned to <@${current}>` : "No editor assigned"];
    if (board) {
        lines.unshift(`**${escapeMarkdown(clip(config.getConfig(SubmissionConfigs.NAME) || "Submission", 130))}**  ·  <#${submission.getId()}>`, "");
    }
    if (history.length) lines.push("\n**Recent changes**");
    for (const event of history.slice(-3).reverse()) {
        const actor = event.by === "bot" ? "LlamaBot" : `<@${event.by}>`;
        const note = event.note ? ` · ${escapeMarkdown(event.note).slice(0, 300)}` : "";
        const from = event.from && event.from !== event.by ? `<@${event.from}> → ` : "";
        const to = event.to ? `<@${event.to}>` : "unassigned";
        lines.push(`<t:${Math.floor(event.at / 1000)}:R> · ${actor} · ${ACTIVITY[event.action]} · ${from}${to}${note}`);
    }
    const components: ActionRowBuilder<StringSelectMenuBuilder>[] = [];
    const canChange = !current || current === interaction.user.id || (board?.manage ?? (isModerator(interaction) || isAdmin(interaction)));
    if (current && !canChange) lines.push("The assigned editor or a moderator can hand off this review.");
    if (canChange && isOpenStatus(config.getConfig(SubmissionConfigs.STATUS))) {
        const channel = await submission.getSubmissionChannel(true);
        if (channel) {
            const choices = await holder.getEditorRotation().candidates(submission, channel);
            const mayClaim = interaction.inCachedGuild() && isEditor(interaction, holder)
                && holder.getEditorRotation().canReview(submission, channel, interaction.member);
            const others = choices.filter(choice => choice.id !== interaction.user.id || !!current);
            const stamp = `${assignmentStamp(current, history)}/${draft}`;
            const menu = board ? board.menu(stamp, current, others, mayClaim) : new EditorMenu().getBuilder(stamp, current, others, mayClaim);
            if (menu.options.length) components.push(new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(menu));
            if (!others.length && !mayClaim && !current) lines.push("\nNo eligible editor has room right now. Authors can’t review their own submission.");
            else if (!others.length && !mayClaim) lines.push("\nNo other editors are available.");
            else if (!others.length) lines.push("\nYou’re the only available editor for this review.");
            else lines.push("\n**Available editors**", ...others.slice(0,4).map(person => {
                const usage = person.limit === null ? person.active : `${person.active}/${person.limit}`;
                return `<@${person.id}>  ·  ${usage} open${person.interested ? "  ·  Subscribed" : ""}`;
            }));
            if (mayClaim && !current && capacityOf(holder, interaction.user.id).limit === 0)
                lines.push("\nYou can volunteer while assignments are paused.");
        }
    }
    const embed = card(current ? "Change editor" : "Choose an editor", "blue", lines.join("\n"));
    await interaction.editReply({ ...await illustrate(embed, "assignment", canIllustrate(interaction.appPermissions)), components });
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
        const menu = new StringSelectMenuBuilder().setCustomId(this.customId.write(stamp))
            .setPlaceholder(current ? "Hand off or release this review" : mayClaim ? "Claim this review or assign an editor" : "Select an editor to assign");
        if (!current && mayClaim) menu.addOptions({ label: "Claim this review", value: "claim" });
        if (current) menu.addOptions({ label: "Return to the unassigned queue", value: "release" });
        if (current && candidates.length) menu.addOptions({ label: "Hand off to next available editor", value: "handoff" });
        for (const editor of candidates.slice(0, 25 - menu.options.length)) {
            const load = editor.limit === null ? String(editor.active) : `${editor.active}/${editor.limit}`;
            menu.addOptions({
                label: `${current ? "Hand off to" : "Assign to"} ${editor.name}`.slice(0, 100),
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
        await interaction.editReply({ content: text, components: [], embeds:[], allowedMentions: { parse: [] } });
    }
}

export const editorCommand = {
    name: "editor",
    build: (sub: SlashCommandSubcommandBuilder) => sub.setDescription("See or change the editor of this submission")
        .addStringOption(option => option.setName("action").setDescription("Show the current assignment by default")
            .addChoices(...ACTIONS.map(name => ({ name, value: name }))))
        .addUserOption(option => option.setName("editor").setDescription("Who to assign, or leave blank for the next available editor on handoff"))
        .addStringOption(option => option.setName("note").setDescription("Staff handoff note").setMaxLength(300)),
    async run(holder: GuildHolder, interaction: ToolInteraction, options: ToolFields) {
        const submission = await review(holder, interaction);
        if (!submission) return;
        await beginTool(interaction);
        const verb = options.getString("action");
        const action = ACTIONS.find(name => name === verb);
        if (!action) return showEditors(holder, interaction, submission);
        const target = action === "assign" || action === "handoff" ? options.getUser("editor")?.id : undefined;
        const text = await change(submission, interaction, action, target, options.getString("note") ?? undefined);
        await interaction.editReply({ content: text, allowedMentions: { parse: [] } });
    },
};

export const capacityCommand = {
    name: "capacity",
    build: (sub: SlashCommandSubcommandBuilder) => sub.setDescription("Check or set how many open reviews you can take")
        .addIntegerOption(option => option.setName("limit").setDescription("0 pauses assignments, -1 removes the limit. Omit to check your workload.").setMinValue(-1).setMaxValue(100)),
    async run(holder: GuildHolder, interaction: ToolInteraction, options: ToolFields) {
        if (!isFeatureOn(holder, "editorAssignments") || !isEditor(interaction, holder)) {
            return answerEphemeral(interaction, "Capacity is available to editors where editor assignments are enabled.");
        }
        await beginTool(interaction);
        const id = interaction.user.id;
        const limit = options.getInteger("limit");
        if (limit !== null) await setCapacity(holder,id,limit);
        const current=capacityOf(holder,id);
        const count = (await openSubmissions(holder)).filter(item => item.editor === id).length;
        const dnc = (await holder.getUserManager().getUserData(id))?.doNotContact;
        const availability = current.limit === 0 ? `New assignments paused. Resume with ${current.resume ? "a limit of "+current.resume : "no limit"}.` : current.limit===null ? "No review limit." : `Limit of ${current.limit}.`;
        const contact = dnc ? " Automatic contact is off. Use /togglednc to rejoin rotation." : "";
        await interaction.editReply(`You have ${count} open review${count === 1 ? "" : "s"}. ${availability}${contact}\nUse /review queue filter:assigned to see your work. You can always volunteer for one eligible review, even while paused.`);
    },
};
