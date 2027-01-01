import {
    ButtonBuilder, ButtonStyle, LabelBuilder, MessageFlags, ModalBuilder, TextInputBuilder, TextInputStyle,
    type ButtonInteraction, type ModalSubmitInteraction,
} from "discord.js";
import { bare } from "../components/CustomIds.js";
import { isFeatureOn } from "../features/Features.js";
import type { GuildHolder } from "../GuildHolder.js";
import { answerEphemeral } from "../interaction/Reply.js";
import type { Button } from "../interface/Button.js";
import type { Modal } from "../interface/Modal.js";
import { SubmissionConfigs } from "../submissions/SubmissionConfigs.js";
import { SubmissionStatus } from "../submissions/SubmissionStatus.js";
import { schedulePanelRedraw } from "../submissions/sections/LastLooked.js";
import { requestHealthScan } from "./ArchiveHealth.js";

/** A reader's report is ordinary, attributable feedback. It never modifies the published entry or its tags. */
export async function reportProblem(holder: GuildHolder, postId: string, authorId: string, reportId: string, text: string): Promise<string> {
    const unavailable = "This post is no longer available for reports.";
    if (!isFeatureOn(holder, "archiveHealth")) return unavailable;
    const content = text.replace(/\s+/g, " ").trim().slice(0, 300);
    if (!content) return "Describe the problem before submitting.";
    const id = await holder.getRepositoryManager().getIndexManager().getSubmissionIDByPostID(postId);
    const submission = id && await holder.getSubmissionsManager().getSubmission(id);
    if (!submission) return unavailable;
    return submission.run(async () => {
        const config = submission.getConfigManager();
        if (!isFeatureOn(holder, "archiveHealth") || config.getConfig(SubmissionConfigs.STATUS) !== SubmissionStatus.ACCEPTED
            || config.getConfig(SubmissionConfigs.POST)?.threadId !== postId) return unavailable;
        const feedback = config.getConfig(SubmissionConfigs.FEEDBACK);
        if (feedback.some(item => item.id === reportId || (item.report && item.authorId === authorId && item.state === "open"))) {
            return "You already have a report open for this post.";
        }
        config.setConfig(SubmissionConfigs.FEEDBACK, [...feedback, {
            id: reportId, authorId, messageId: postId, text: content, at: Date.now(), addressedTo: "author",
            kind: "feedback", source: "person", state: "open", report: true,
        }]);
        await submission.save();
        requestHealthScan(holder);
        if (isFeatureOn(holder, "panel")) schedulePanelRedraw(submission);
        return "Added your report to the submission's feedback and the staff review board.";
    });
}

export class ReportButton implements Button<void> {
    readonly customId = bare("health-report");
    getID() { return this.customId.id; }
    getBuilder() { return new ButtonBuilder().setCustomId(this.customId.write()).setLabel("Report a problem").setStyle(ButtonStyle.Secondary); }
    async execute(holder: GuildHolder, interaction: ButtonInteraction) {
        if (!isFeatureOn(holder, "archiveHealth")) return answerEphemeral(interaction, "Reports are turned off in this archive.");
        await interaction.showModal(new ReportModal().getBuilder());
    }
}

export class ReportModal implements Modal<void> {
    readonly customId = bare("health-problem");
    getID() { return this.customId.id; }
    getBuilder() {
        const text = new TextInputBuilder().setCustomId("issue").setStyle(TextInputStyle.Paragraph).setRequired(true).setMaxLength(300)
            .setPlaceholder("What happened? Include the version and how to reproduce it.");
        return new ModalBuilder().setCustomId(this.customId.write()).setTitle("Report a problem")
            .addLabelComponents(new LabelBuilder().setLabel("What went wrong?").setDescription("Your name and report will appear in submission feedback.").setTextInputComponent(text));
    }
    async execute(holder: GuildHolder, interaction: ModalSubmitInteraction) {
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        const result = await reportProblem(holder, interaction.channelId ?? "", interaction.user.id, interaction.id, interaction.fields.getTextInputValue("issue"));
        await interaction.editReply(result);
    }
}
