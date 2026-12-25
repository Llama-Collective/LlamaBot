import { ButtonBuilder, ButtonStyle, type ButtonInteraction } from "discord.js";
import { button, buttons, canIllustrate, page, replacePage, sectionPages, sendPrivatePage, type Page } from "../ui/Design.js";
import { isFeatureOn } from "../features/Features.js";
import type { GuildHolder } from "../GuildHolder.js";
import { requestHealthScan } from "../health/ArchiveHealth.js";
import { markBoardDirty } from "../review/BoardMessage.js";
import type { Button } from "../interface/Button.js";
import { answerEphemeral } from "../interaction/Reply.js";
import { withSubmission } from "../interaction/SubmissionGuard.js";
import { canEditSubmission } from "../permissions/Permissions.js";
import type { Submission } from "../submissions/Submission.js";
import { SubmissionConfigs } from "../submissions/SubmissionConfigs.js";
import { correctItem, feedbackSource, FeedbackIds, FEEDBACK_PAGE, itemLine, listOrder, type FeedbackActionArgs } from "./FeedbackDisplay.js";
import { feedbackFor } from "./FeedbackAccess.js";

/**
 * The feedback list, for anyone involved (decision 72: kept by the agent, corrected by people): the panel's
 * "Feedback (n)" opens it privately; each item can be resolved, dismissed or reopened, which marks it corrected by a
 * person so the agent leaves it alone from then on. Prefix `fb-`.
 */

function currentFeedback(submission: Submission) {
    return listOrder(feedbackFor(submission));
}

export function feedbackPage(submission: Submission, requested = 0, now = Date.now()): Page {
    const items = currentFeedback(submission);
    if (!items.length) return { title: "No feedback yet", description: "Questions and reports for this submission will appear here.", tone: "muted" };
    const open = items.filter(item => item.state === "open").length;
    const chunks = sectionPages(items.map(item => {
        const source = feedbackSource(item, submission.getGuildHolder().getGuildId(), submission.getId());
        const action = (verb: FeedbackActionArgs["action"], label: string, style?: ButtonStyle) =>
            button(FeedbackIds.action.write({ action: verb, id: item.id }), label, style);
        return {
            text: itemLine(item, now) + (source ? `  ·  [Original message](<${source}>)` : ""), divide: true,
            controls: item.state === "open" ? buttons(action("resolve","Resolve",ButtonStyle.Success),action("dismiss","Dismiss"))
                : buttons(action("reopen","Reopen")),
        };
    }), FEEDBACK_PAGE);
    const pages = chunks.length;
    const index = Math.max(0, Math.min(pages - 1, requested));
    const nav = [];
    if (index > 0) nav.push(button(FeedbackIds.list.write(index - 1), "Previous"));
    if (index + 1 < pages) nav.push(button(FeedbackIds.list.write(index + 1), "Next"));
    return {
        title: open ? `Feedback · ${open} open` : "All feedback addressed", tone: open ? "teal" : "ready", pose: open ? "feedback" : "resolved",
        sections: chunks[index],
        controls: nav.length ? [buttons(...nav)] : [],
        footer: pages > 1 ? `Page ${index + 1} of ${pages}` : undefined,
    };
}

async function redraw(interaction: ButtonInteraction, submission: Submission, index: number) {
    await interaction.update(replacePage(await page(feedbackPage(submission, index), canIllustrate(interaction.appPermissions), interaction), interaction.message));
}

async function involved(guildHolder: GuildHolder, interaction: ButtonInteraction): Promise<Submission | null> {
    if (!isFeatureOn(guildHolder, "submissionAgent") && !isFeatureOn(guildHolder, "archiveHealth") && !isFeatureOn(guildHolder, "messageMenu")) {
        await answerEphemeral(interaction, "Feedback is turned off for this archive.");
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
            await redraw(interaction, submission, page);
            return;
        }
        await sendPrivatePage(interaction, feedbackPage(submission));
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
            markBoardDirty(guildHolder, Date.now(), "review");
            if (item.report) requestHealthScan(guildHolder);
        }
        await redraw(interaction, submission, Math.floor(Math.max(0, index) / FEEDBACK_PAGE));
        if (changed) await submission.statusUpdated().catch(error => console.error("Failed to redraw the panel after a feedback correction:", error));
    }
}
