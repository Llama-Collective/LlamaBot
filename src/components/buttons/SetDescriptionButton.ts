import { beginSelection, currentSelectionTask, selection, staleSelection } from "../menus/FileSelection.js";
import { ButtonBuilder, ButtonInteraction, ButtonStyle, Snowflake } from "discord.js";
import { GuildHolder } from "../../GuildHolder.js";
import { Button } from "../../interface/Button.js";
import { canEditSubmission, replyEphemeral, truncateStringWithEllipsis } from "../../utils/Util.js";
import { AttachmentInfoModal } from "../modals/AttachmentInfoModal.js";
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

        const attachmentSetTaskData = taskID ? currentSelectionTask(submission, isImage, taskID, id) : null;
        if (taskID && !attachmentSetTaskData) {
            await replyEphemeral(interaction, staleSelection);
            return;
        }
        const files = attachmentSetTaskData?.toSet ?? selection(submission, isImage) ?? [];
        const index = files.findIndex(file => file.id === id);
        const attachment = files[index];
        if (!attachment) {
            await replyEphemeral(interaction, 'Attachment not found');
            return;
        }

        const task = taskID || beginSelection(submission, isImage, [attachment], files, "edit").identifier;
        const modal = new AttachmentInfoModal().getBuilder(index + 1, attachment.name || "Unknown", attachment.description || "", isImage, id, task, files.length);
        await interaction.showModal(modal);
    }
}
