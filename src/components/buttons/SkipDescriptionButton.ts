import { embedImageUrl } from "../../crea/PreviewImage.js";
import { clip, color } from "../../ui/Design.js";
import { ActionRowBuilder, ButtonBuilder, ButtonInteraction, ButtonStyle, EmbedBuilder, Snowflake } from "discord.js";
import { GuildHolder } from "../../GuildHolder.js";
import { Button } from "../../interface/Button.js";
import { canEditSubmission, escapeDiscordString, replyEphemeral, truncateFileName } from "../../utils/Util.js";
import { AttachmentAskDescriptionData } from "../../submissions/Attachment.js";
import { SetDescriptionButton } from "./SetDescriptionButton.js";
import { SetImagesMenu } from "../menus/SetImagesMenu.js";
import { SetAttachmentsMenu } from "../menus/SetAttachmentsMenu.js";
import { getAttachmentDescriptionForMenus, isAttachmentImage } from "../../utils/AttachmentUtils.js";
import { withSubmission } from "../../interaction/SubmissionGuard.js";
import { CustomIds, type SkipDescriptionArgs } from "../CustomIds.js";

export class SkipDescriptionButton implements Button {
    readonly customId = CustomIds.skipDescriptionButton;

    getID(): string {
        return this.customId.id;
    }

    getBuilder(isImage: boolean, attachmentID: Snowflake, taskID: string, all: boolean): ButtonBuilder {
        return new ButtonBuilder()
            .setCustomId(this.customId.write({ isImage, attachmentId: attachmentID, taskId: taskID, all }))
            .setLabel(all ? 'Skip all' : 'Skip')
            .setStyle(all ? ButtonStyle.Danger : ButtonStyle.Secondary);
    }

    async execute(guildHolder: GuildHolder, interaction: ButtonInteraction, { isImage, attachmentId: attachmentID, taskId: taskID, all: isAll }: SkipDescriptionArgs): Promise<void> {
        const submission = await withSubmission(guildHolder, interaction, canEditSubmission);
        if (!submission) return;

        const processing = isImage ? submission.imagesProcessing : submission.attachmentsProcessing;

        if (processing) {
            replyEphemeral(interaction, `${isImage ? 'Images' : 'Attachments'} are currently being processed. Please wait until they are done.`);
            return;
        }

        const data = guildHolder.getBot().getTempDataStore().getEntry(taskID);
        const attachmentSetTaskData = data ? data.data as AttachmentAskDescriptionData : null;

        if (!attachmentSetTaskData) {
            replyEphemeral(interaction, 'Task data not found');
            return;
        }

        let skippedAttachment = null;

        if (!isAll) {
            // check if attachmentID is first in toAsk
            if (attachmentSetTaskData.toAsk.length === 0 || attachmentSetTaskData.toAsk[0].id !== attachmentID) {
                replyEphemeral(interaction, 'This attachment is not the current one to set description for.');
                return;
            }

            // remove from toAsk and add to toSet without description
            skippedAttachment = attachmentSetTaskData.toAsk.shift();
        } else {
            attachmentSetTaskData.toAsk.length = 0;
        }



        if (attachmentSetTaskData.toAsk.length > 0) {
            // ask for the next one
            const nextAttachment = attachmentSetTaskData.toAsk[0];
            const askButton = new SetDescriptionButton().getBuilder(nextAttachment.name, isImage, nextAttachment.id, taskID);
            const skipButton = new SkipDescriptionButton().getBuilder(isImage, nextAttachment.id, taskID, false);
            const row = new ActionRowBuilder().addComponents(askButton, skipButton);

            if (!skippedAttachment) {
                throw new Error('Skipped attachment is null when it should not be.');
            }

            const embed = new EmbedBuilder().setColor(color.sand);

            embed.setTitle(truncateFileName(escapeDiscordString(nextAttachment.name), 256))
                .setDescription(clip(getAttachmentDescriptionForMenus(nextAttachment) || 'No description',4096));

            if (isAttachmentImage(nextAttachment)) {
                embed.setThumbnail(embedImageUrl(nextAttachment.url) ?? null);
            }

            await interaction.update({
                content: `Skipped description for **${escapeDiscordString(skippedAttachment.name)}**.` +
                    `\n\nSet a description for the next ${isImage ? 'image' : 'attachment'} **${escapeDiscordString(nextAttachment.name)}**?`,
                components: [row as any],
                embeds: [embed]
            });
        } else {
            // all done, set attachments
            await interaction.deferUpdate();
            guildHolder.getBot().getTempDataStore().removeEntry(taskID);
            if (isImage) {
                await SetImagesMenu.setAndReply(submission, interaction, attachmentSetTaskData.toSet);
            } else {
                await SetAttachmentsMenu.setAttachmentsAndSetResponse(submission, attachmentSetTaskData.toSet, interaction);
            }
        }

    }

}
