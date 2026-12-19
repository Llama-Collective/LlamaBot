import { ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags, type ButtonInteraction, type InteractionUpdateOptions } from "discord.js";
import { isFeatureOn } from "../features/Features.js";
import type { GuildHolder } from "../GuildHolder.js";
import { requestHealthScan } from "../health/ArchiveHealth.js";
import type { Button } from "../interface/Button.js";
import { answerEphemeral } from "../interaction/Reply.js";
import { withSubmission } from "../interaction/SubmissionGuard.js";
import { canEditSubmission } from "../permissions/Permissions.js";
import type { Submission } from "../submissions/Submission.js";
import { SubmissionConfigs } from "../submissions/SubmissionConfigs.js";
import { correctItem, FeedbackIds, FEEDBACK_PAGE, itemLine, listOrder, visibleFeedback, type FeedbackActionArgs } from "./FeedbackDisplay.js";

/**
 * The feedback list, for anyone involved (decision 72: kept by the agent, corrected by people): the panel's
 * "Feedback (n)" opens it privately; each item can be resolved, dismissed or reopened, which marks it corrected by a
 * person so the agent leaves it alone from then on. Prefix `fb-`.
 */

function currentFeedback(submission: Submission) {
    const holder = submission.getGuildHolder();
    return listOrder(visibleFeedback(submission.getConfigManager().getConfig(SubmissionConfigs.FEEDBACK),
        isFeatureOn(holder, "submissionAgent"), isFeatureOn(holder, "archiveHealth")));
}

function feedbackMessage(submission: Submission, requested = 0, now = Date.now()): InteractionUpdateOptions & { content: string } {
    const items = currentFeedback(submission);
    if (items.length === 0) return { content: "Nothing is on the feedback list.", components: [], allowedMentions: { parse: [] } };
    const open = items.filter(item => item.state === "open").length;
    const pages = Math.ceil(items.length / FEEDBACK_PAGE);
    const page = Math.min(pages - 1, requested);
    const batch = items.slice(page * FEEDBACK_PAGE, (page + 1) * FEEDBACK_PAGE);
    const lines = batch.map((item, i) => `${i + 1}. ${itemLine(item, now).slice(0, 460)}`);
    const rows = batch.map((item, i) => {
        const row = new ActionRowBuilder<ButtonBuilder>();
        if (item.state === "open") {
            row.addComponents(
                new ButtonBuilder().setCustomId(FeedbackIds.action.write({ action: "resolve", id: item.id })).setLabel(`${i + 1}: Resolved`).setStyle(ButtonStyle.Success),
                new ButtonBuilder().setCustomId(FeedbackIds.action.write({ action: "dismiss", id: item.id })).setLabel(`${i + 1}: Not feedback`).setStyle(ButtonStyle.Secondary),
            );
        } else {
            row.addComponents(new ButtonBuilder().setCustomId(FeedbackIds.action.write({ action: "reopen", id: item.id })).setLabel(`${i + 1}: Reopen`).setStyle(ButtonStyle.Secondary));
        }
        return row;
    });
    if (pages > 1) {
        const navigation = new ActionRowBuilder<ButtonBuilder>();
        if (page > 0) navigation.addComponents(new ButtonBuilder().setCustomId(FeedbackIds.list.write(page - 1)).setLabel("Previous").setStyle(ButtonStyle.Secondary));
        if (page + 1 < pages) navigation.addComponents(new ButtonBuilder().setCustomId(FeedbackIds.list.write(page + 1)).setLabel("Next").setStyle(ButtonStyle.Secondary));
        rows.push(navigation);
    }
    return {
        content: `**Feedback: ${open} open**${pages > 1 ? ` · Page ${page + 1} of ${pages}` : ""}\n${lines.join("\n")}`,
        components: rows,
        allowedMentions: { parse: [] },
    };
}

async function involved(guildHolder: GuildHolder, interaction: ButtonInteraction): Promise<Submission | null> {
    if (!isFeatureOn(guildHolder, "submissionAgent") && !isFeatureOn(guildHolder, "archiveHealth")) {
        await answerEphemeral(interaction, "The submission agent is not turned on for this archive.");
        return null;
    }
    return withSubmission(guildHolder, interaction, null);
}

export class FeedbackListButton implements Button<void | number> {
    readonly customId = FeedbackIds.list;

    getID(): string {
        return this.customId.id;
    }

    getBuilder(open: number): ButtonBuilder {
        return new ButtonBuilder().setCustomId(this.customId.write()).setLabel(`Feedback (${open})`).setStyle(ButtonStyle.Secondary);
    }

    async execute(guildHolder: GuildHolder, interaction: ButtonInteraction, page?: number | void): Promise<void> {
        const submission = await involved(guildHolder, interaction);
        if (!submission) return;
        if (typeof page === "number") {
            await interaction.update(feedbackMessage(submission, page));
            return;
        }
        const message = feedbackMessage(submission);
        await interaction.reply({ content: message.content, components: message.components, allowedMentions: { parse: [] }, flags: MessageFlags.Ephemeral });
    }
}

export class FeedbackActionButton implements Button<FeedbackActionArgs> {
    readonly customId = FeedbackIds.action;

    getID(): string {
        return this.customId.id;
    }

    getBuilder(args: FeedbackActionArgs): ButtonBuilder {
        return new ButtonBuilder().setCustomId(this.customId.write(args)).setLabel(args.action).setStyle(ButtonStyle.Secondary);
    }

    async execute(guildHolder: GuildHolder, interaction: ButtonInteraction, args: FeedbackActionArgs): Promise<void> {
        const submission = await involved(guildHolder, interaction);
        if (!submission) return;
        if (!canEditSubmission(interaction, submission)) {
            await answerEphemeral(interaction, "Only the post's authors, endorsers and editors can correct the feedback list.");
            return;
        }
        // Bot.inSubmissionThread already holds the submission queue for this panel action.
        const config = submission.getConfigManager();
        const items = config.getConfig(SubmissionConfigs.FEEDBACK);
        const visible = currentFeedback(submission);
        const index = visible.findIndex(entry => entry.id === args.id);
        const item = visible[index];
        const changed = item && (args.action === "reopen") !== (item.state === "open");
        if (changed) {
            config.setConfig(SubmissionConfigs.FEEDBACK, items.map(entry => entry.id === args.id ? correctItem(entry, args.action, interaction.user.id, Date.now()) : entry));
            await submission.save();
            if (item.report) requestHealthScan(guildHolder);
        }
        await interaction.update(feedbackMessage(submission, Math.floor(Math.max(0, index) / FEEDBACK_PAGE)));
        if (changed) await submission.statusUpdated().catch(error => console.error("Failed to redraw the panel after a feedback correction:", error));
    }
}
