import { ActionRowBuilder, ButtonBuilder, ButtonInteraction, ButtonStyle, MessageFlags, ModalMessageModalSubmitInteraction } from "discord.js";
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
            .setLabel('Edit details')
            .setStyle(ButtonStyle.Secondary);
    }

    async execute(guildHolder: GuildHolder, interaction: ButtonInteraction, isImage: boolean): Promise<void> {
        const submission = await withSubmission(guildHolder, interaction, canEditSubmission);
        if (!submission) return;

        const processing = isImage ? submission.imagesProcessing : submission.attachmentsProcessing;

        if (processing) {
            replyEphemeral(interaction, `${isImage ? 'Images' : 'Attachments'} are currently being processed. Please wait until they are done.`);
            return;
        }

        await this.sendAttachmentEditButtons(submission, isImage, interaction);
    }

    public async sendAttachmentEditButtons(submission: Submission, isImage: boolean, interaction: ButtonInteraction | ModalMessageModalSubmitInteraction): Promise<void> {
        const currentAttachments: BaseAttachment[] = submission.getConfigManager().getConfig(isImage ? SubmissionConfigs.IMAGES : SubmissionConfigs.ATTACHMENTS) || [];

        if (currentAttachments.length === 0) {
            if (!interaction.isModalSubmit()) {
                replyEphemeral(interaction, `There are no ${isImage ? 'images' : 'attachments'} set for this submission.`);
            }
            return;
        }

        const rows: ActionRowBuilder<any>[] = [];

        if (currentAttachments.length > 0) {
            rows.push(new ActionRowBuilder());
        }

        currentAttachments.forEach(attachment => {
            const currentRow = rows[rows.length - 1];
            const editDescriptionButton = new SetDescriptionButton().getBuilder(attachment.name, isImage, attachment.id, '');
            if (currentRow.components.length >= 5) {
                const newRow = new ActionRowBuilder().addComponents(editDescriptionButton);
                rows.push(newRow);
            } else {
                currentRow.addComponents(editDescriptionButton);
            }
        });

        if (!interaction.isModalSubmit()) {
            await interaction.reply({
                content: `Select the ${isImage ? 'images' : 'attachments'} you want to edit:`,
                components: rows,
                flags: [MessageFlags.Ephemeral],
            });
        } else {
            await interaction.update({
                content: `Select the ${isImage ? 'images' : 'attachments'} you want to edit:`,
                components: rows,
            });
        }
    }

}
