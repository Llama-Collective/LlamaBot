import { editOptions } from "../menus/PickerPages.js";
import { ButtonBuilder, ButtonInteraction, ButtonStyle, MessageFlags, ModalMessageModalSubmitInteraction } from "discord.js";
import { GuildHolder } from "../../GuildHolder.js";
import { Button } from "../../interface/Button.js";
import { canEditSubmission, replyEphemeral } from "../../utils/Util.js";
import { BaseAttachment } from "../../submissions/Attachment.js";
import { SubmissionConfigs } from "../../submissions/SubmissionConfigs.js";
import { SetDescriptionButton } from "./SetDescriptionButton.js";
import { Submission } from "../../submissions/Submission.js";
import { withSubmission } from "../../interaction/SubmissionGuard.js";
import { CustomIds } from "../CustomIds.js";

export class EditInfoMultipleButton implements Button {
    readonly customId = CustomIds.editInfoMultipleButton;

    getID(): string {
        return this.customId.id;
    }

    getBuilder(isImage: boolean): ButtonBuilder {
        return new ButtonBuilder()
            .setCustomId(this.customId.write(isImage))
            .setLabel("Edit details")
            .setStyle(ButtonStyle.Secondary);
    }

    async execute(guildHolder: GuildHolder, interaction: ButtonInteraction, isImage: boolean): Promise<void> {
        const submission = await withSubmission(guildHolder, interaction, canEditSubmission);
        if (!submission) return;

        const processing = isImage ? submission.imagesProcessing : submission.attachmentsProcessing;

        if (processing) {
            replyEphemeral(
                interaction,
                `${isImage ? "Images" : "Attachments"} are currently being processed. Please wait until they are done.`
            );
            return;
        }

        await this.sendAttachmentEditButtons(submission, isImage, interaction);
    }

    public async sendAttachmentEditButtons(
        submission: Submission,
        isImage: boolean,
        interaction: ButtonInteraction | ModalMessageModalSubmitInteraction,
        requested = 0
    ): Promise<void> {
        const currentAttachments: BaseAttachment[] =
            submission.getConfigManager().getConfig(isImage ? SubmissionConfigs.IMAGES : SubmissionConfigs.ATTACHMENTS) || [];

        if (currentAttachments.length === 0) {
            if (!interaction.isModalSubmit()) {
                replyEphemeral(interaction, `There are no ${isImage ? "images" : "attachments"} set for this submission.`);
            }
            return;
        }

        const reply = editOptions(
            isImage ? "Which image would you like to edit?" : "Which file would you like to edit?",
            isImage ? "edit-images" : "edit-files",
            currentAttachments,
            (file) => new SetDescriptionButton().getBuilder(file.name, isImage, file.id, ""),
            requested
        );
        if (interaction.deferred) await interaction.editReply(reply);
        else if (interaction.isModalSubmit()) await interaction.update(reply);
        else await interaction.reply({ ...reply, flags: MessageFlags.Ephemeral });
    }
}
