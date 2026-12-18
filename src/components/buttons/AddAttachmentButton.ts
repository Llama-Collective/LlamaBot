import { ButtonBuilder, ButtonInteraction, ButtonStyle } from "discord.js";
import { GuildHolder } from "../../GuildHolder.js";
import { Button } from "../../interface/Button.js";
import { canEditSubmission, replyEphemeral } from "../../utils/Util.js";
import { AddAttachmentModal } from "../modals/AddAttachmentModal.js";
import { SubmissionConfigs } from "../../submissions/SubmissionConfigs.js";
import { withSubmission } from "../../interaction/SubmissionGuard.js";
import { CustomIds } from "../CustomIds.js";

export class AddAttachmentButton implements Button {
    readonly customId = CustomIds.addAttachmentButton;

    getID(): string {
        return this.customId.id;
    }

    getBuilder(): ButtonBuilder {
        return new ButtonBuilder()
            .setCustomId(this.customId.write())
            .setLabel('Add Attachment Not In List')
            .setStyle(ButtonStyle.Primary)
    }

    async execute(guildHolder: GuildHolder, interaction: ButtonInteraction): Promise<void> {
        const submission = await withSubmission(guildHolder, interaction, canEditSubmission);
        if (!submission) return;

        // check if attachments exceed 10
        if ((submission.getConfigManager().getConfig(SubmissionConfigs.ATTACHMENTS) || []).length >= 10) {
            replyEphemeral(interaction, 'You cannot add more than 10 attachments to a submission!');
            return;
        }

        const attachmentCount = (submission.getConfigManager().getConfig(SubmissionConfigs.ATTACHMENTS) || []).length;

        const modal = new AddAttachmentModal().getBuilder(attachmentCount + 1);
        await interaction.showModal(modal);
    }
}