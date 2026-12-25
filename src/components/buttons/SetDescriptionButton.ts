import { ButtonBuilder, ButtonInteraction, ButtonStyle, Snowflake } from "discord.js";
import { GuildHolder } from "../../GuildHolder.js";
import { Button } from "../../interface/Button.js";
import { canEditSubmission, replyEphemeral, truncateStringWithEllipsis } from "../../utils/Util.js";
import { AttachmentInfoModal } from "../modals/AttachmentInfoModal.js";
import { AttachmentAskDescriptionData, BaseAttachment } from "../../submissions/Attachment.js";
import { SubmissionConfigs } from "../../submissions/SubmissionConfigs.js";
import { withSubmission } from "../../interaction/SubmissionGuard.js";
import { CustomIds, type AttachmentInfoArgs } from "../CustomIds.js";

export class SetDescriptionButton implements Button {
    readonly customId = CustomIds.setDescriptionButton;

    getID(): string {
        return this.customId.id;
    }

    getBuilder(attachmentName: string, isImage: boolean, id: Snowflake, taskID: string): ButtonBuilder {
        return new ButtonBuilder()
            .setCustomId(this.customId.write({ isImage, attachmentId: id, taskId: taskID }))
            .setLabel(truncateStringWithEllipsis(taskID.length > 0 ? "Add details" : `Edit ${attachmentName}` , 80))
            .setStyle(taskID.length > 0 ? ButtonStyle.Primary : ButtonStyle.Secondary);
    }

    async execute(guildHolder: GuildHolder, interaction: ButtonInteraction, { isImage, attachmentId: id, taskId: taskID }: AttachmentInfoArgs): Promise<void> {
        const submission = await withSubmission(guildHolder, interaction, canEditSubmission);
        if (!submission) return;

        const processing = isImage ? submission.imagesProcessing : submission.attachmentsProcessing;

        if (processing) {
            replyEphemeral(interaction, `${isImage ? 'Images' : 'Attachments'} are currently being processed. Please wait until they are done.`);
            return;
        }

        const data = taskID.length > 0 ? await guildHolder.getBot().getTempDataStore().getEntry(taskID) : null;
        const attachmentSetTaskData = data ? data.data as AttachmentAskDescriptionData : null;
        if (taskID && (!attachmentSetTaskData || attachmentSetTaskData.areImages !== isImage)) {
            await replyEphemeral(interaction, "This selection expired. Open the file picker again.");
            return;
        }
        const currentAttachments: BaseAttachment[] = submission.getConfigManager().getConfig(isImage ? SubmissionConfigs.IMAGES : SubmissionConfigs.ATTACHMENTS) || [];

        let attachmentIndex: number = -1;
        let attachment: BaseAttachment | null = null;
        if (attachmentSetTaskData) {
            attachmentIndex = attachmentSetTaskData.toSet.findIndex(att => att.id === id);
            if (attachmentIndex !== -1) {
                attachment = attachmentSetTaskData.toSet[attachmentIndex];
            }
        } else {
            attachmentIndex = currentAttachments.findIndex(att => att.id === id);
            if (attachmentIndex !== -1) {
                attachment = currentAttachments[attachmentIndex];
            }
        }

        if (attachmentIndex === -1) {
            replyEphemeral(interaction, 'Attachment not found');
            return;
        }


        const modal = new AttachmentInfoModal().getBuilder(attachmentIndex + 1, attachment?.name || "Unknown", attachment?.description || "", isImage, id, taskID);
        await interaction.showModal(modal);
    }
}
