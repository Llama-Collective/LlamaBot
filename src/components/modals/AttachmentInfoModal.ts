import { advanceSelection, currentSelectionTask, selection, staleSelection } from "../menus/FileSelection.js";
import { prepareReviewEdit } from "../../review/ReviewChange.js";
import { editableText } from "../../ui/DiscordLimits.js";
import { embedImageUrl } from "../../crea/PreviewImage.js";
import { clip, color } from "../../ui/Design.js";
import { ActionRowBuilder, EmbedBuilder, LabelBuilder, MessageFlags, ModalBuilder, ModalSubmitInteraction, Snowflake, TextInputBuilder, TextInputStyle } from "discord.js";
import { postActivity } from "../../notify/ChangeReplies.js";
import { GuildHolder } from "../../GuildHolder.js";
import { Modal } from "../../interface/Modal.js";
import { canEditSubmission, deepClone, escapeDiscordString, replyEphemeral, truncateFileName, truncateStringWithEllipsis } from "../../utils/Util.js";
import { SubmissionConfigs } from "../../submissions/SubmissionConfigs.js";
import { SetDescriptionButton } from "../buttons/SetDescriptionButton.js";
import { SkipDescriptionButton } from "../buttons/SkipDescriptionButton.js";
import { SetAttachmentsMenu } from "../menus/SetAttachmentsMenu.js";
import { SetImagesMenu } from "../menus/SetImagesMenu.js";
import { changeAttachmentName, changeImageName, getAttachmentDescriptionForMenus, editedFileName, getFileNameWithoutExtension, isAttachmentImage } from "../../utils/AttachmentUtils.js";
import { EditInfoMultipleButton } from "../buttons/EditInfoMultipleButton.js";
import { withSubmission } from "../../interaction/SubmissionGuard.js";
import { CustomIds, type AttachmentInfoArgs } from "../CustomIds.js";

export class AttachmentInfoModal implements Modal {
    readonly customId = CustomIds.attachmentInfoModal;

    getID(): string {
        return this.customId.id;
    }

    getBuilder(ordinal: number, attachmentName: string, attachmentDescription: string, isImage: boolean, id: Snowflake, taskID: string): ModalBuilder {

        const modal = new ModalBuilder()
            .setCustomId(this.customId.write({ isImage, attachmentId: id, taskId: taskID }))
            .setTitle(truncateStringWithEllipsis(`Info for ${attachmentName}`, 45))

        const nameInput = new TextInputBuilder()
            .setCustomId('nameInput')
            .setPlaceholder('Attachment Name')
            .setMaxLength(Math.min(4000, Math.max(100, getFileNameWithoutExtension(attachmentName).length)))
            .setValue(editableText(getFileNameWithoutExtension(attachmentName), "The filename"))
            .setStyle(TextInputStyle.Short)
            .setRequired(true);

        const nameLabel = new LabelBuilder()
            .setLabel('Name')
            .setTextInputComponent(nameInput);

        const descriptionInput = new TextInputBuilder()
            .setCustomId('descriptionInput')
            .setPlaceholder('Optional description')
            .setMaxLength(Math.min(4000, Math.max(300, attachmentDescription.length)))
            .setValue(editableText(attachmentDescription, "The description"))
            .setStyle(TextInputStyle.Paragraph)
            .setRequired(false);

        const descriptionLabel = new LabelBuilder()
            .setLabel('Description')
            .setTextInputComponent(descriptionInput);

        const orderInput = new TextInputBuilder()
            .setCustomId('orderInput')
            .setPlaceholder('Lower numbers are displayed first.')
            .setStyle(TextInputStyle.Short)
            .setValue(ordinal.toString())
            .setRequired(true)

        const orderLabel = new LabelBuilder()
            .setLabel('Position in list')
            .setTextInputComponent(orderInput);


        modal.addLabelComponents(
            nameLabel,
            descriptionLabel,
            orderLabel
        );

        return modal
    }

    async execute(guildHolder: GuildHolder, interaction: ModalSubmitInteraction, { isImage, attachmentId: id, taskId: taskID }: AttachmentInfoArgs): Promise<void> {

        const submission = await withSubmission(guildHolder, interaction, canEditSubmission);
        if (!submission) return;

        const processing = isImage ? submission.imagesProcessing : submission.attachmentsProcessing;
        if (processing) {
            replyEphemeral(interaction, `${isImage ? 'Images' : 'Attachments'} are currently being processed. Please wait until they are done.`);
            return;
        }

        const task = taskID ? currentSelectionTask(submission, isImage, taskID, id) : null;
        if (taskID && !task) {
            await replyEphemeral(interaction, staleSelection);
            return;
        }
        const attachmentSetTaskData = task?.mode === "choose" ? task : null;
        const selected = selection(submission, isImage) ?? [];
        const currentAttachments = selected.map(file => ({...file}));
        const toSetAttachments = attachmentSetTaskData ? attachmentSetTaskData.toSet : currentAttachments;
        let foundAttachmentIndex: number = -1;
        let foundAttachment = null;

        foundAttachmentIndex = toSetAttachments.findIndex(att => att.id === id);
        if (foundAttachmentIndex !== -1) {
            foundAttachment = toSetAttachments[foundAttachmentIndex];
        }

        if (!foundAttachment) {
            replyEphemeral(interaction, `${isImage ? 'Image' : 'Attachment'} not found!`)
            return;
        }

        const name = interaction.fields.getTextInputValue('nameInput');
        const description = (interaction.fields.getTextInputValue('descriptionInput') || '').replace(/\n/g, ' ').trim();
        const ordinal = parseInt(interaction.fields.getTextInputValue('orderInput')) || 0;
        const ordinalClamped = Math.min(Math.max(1, ordinal), toSetAttachments.length);
        if (description.length > 300) {
            replyEphemeral(interaction, 'Description cannot exceed 300 characters!');
            return;
        }

        if (name.length === 0 || name.length > 100) {
            replyEphemeral(interaction, 'Name must be between 1 and 100 characters long!');
            return;
        }

        const newName = editedFileName(foundAttachment.name, name);
        const renamed = newName !== foundAttachment.name;

        if (!renamed && (foundAttachment.description ?? "") === description && ordinalClamped === foundAttachmentIndex + 1) {
            replyEphemeral(interaction, 'No changes were made to the attachment info.');
            return;
        }

        if (!attachmentSetTaskData) {
            if (interaction.isFromMessage()) await interaction.deferUpdate();
            if (selected !== selection(submission, isImage) || (taskID && !currentSelectionTask(submission, isImage, taskID, id))) {
                await replyEphemeral(interaction, staleSelection);
                return;
            }
        }
        const save = prepareReviewEdit(submission, interaction.user.id, isImage ? "Images" : "Files");
        const oldFile = deepClone(foundAttachment);
        foundAttachment.name = newName;
        foundAttachment.description = description;

        // update ordinal
        if (ordinalClamped !== foundAttachmentIndex + 1) {
            // move the attachment in the array
            const arrayToModify = attachmentSetTaskData ? attachmentSetTaskData.toSet : currentAttachments;
            arrayToModify.splice(foundAttachmentIndex, 1);
            arrayToModify.splice(ordinalClamped - 1, 0, foundAttachment);
        }

        if (attachmentSetTaskData) {
            attachmentSetTaskData.toAsk.shift();

            // are any left?
            if (attachmentSetTaskData.toAsk.length > 0) {
                // ask for the next one
                const nextAttachment = attachmentSetTaskData.toAsk[0];
                const askButton = new SetDescriptionButton().getBuilder(nextAttachment.name, isImage, nextAttachment.id, taskID);
                const skipButton = new SkipDescriptionButton().getBuilder(isImage, nextAttachment.id, taskID, false);
                const row = new ActionRowBuilder().addComponents(askButton, skipButton);


                const embed = new EmbedBuilder().setColor(color.sand);

                embed.setTitle(truncateFileName(escapeDiscordString(nextAttachment.name), 256))
                    .setDescription(clip(getAttachmentDescriptionForMenus(nextAttachment) || 'No description',4096));

                if (isAttachmentImage(nextAttachment)) {
                    embed.setThumbnail(embedImageUrl(nextAttachment.url) ?? null);
                }

                if (interaction.isFromMessage()) {
                    await interaction.update({
                        content: `Set info for ${isImage ? 'image' : 'attachment'} **${escapeDiscordString(foundAttachment.name)}**:\n${foundAttachment.description ? `Description: ${foundAttachment.description}` : 'No description set.'}` +
                            `\n\nSet a description for the next ${isImage ? 'image' : 'attachment'} **${escapeDiscordString(nextAttachment.name)}**?`,
                        components: [row as any],
                        embeds: [embed]
                    });
                    advanceSelection(submission, taskID, id, attachmentSetTaskData);
                }
            } else {
                // all done, set attachments
                await interaction.deferUpdate();
                if (!advanceSelection(submission, taskID, id, attachmentSetTaskData)) {
                    await replyEphemeral(interaction, staleSelection);
                    return;
                }
                if (isImage) {
                    await SetImagesMenu.setAndReply(submission, interaction, attachmentSetTaskData.toSet);
                } else {
                    await SetAttachmentsMenu.setAttachmentsAndSetResponse(submission, attachmentSetTaskData.toSet, interaction);
                }
            }
        } else if (currentAttachments.includes(foundAttachment)) {
            if (renamed) {
                // rename the file on disk
                if (isImage) {
                    await changeImageName(submission.getProcessedImagesFolder(), oldFile, foundAttachment);
                } else {
                    await changeAttachmentName(submission.getAttachmentFolder(), oldFile, foundAttachment);
                }
            }

            submission.getConfigManager().setConfig(isImage ? SubmissionConfigs.IMAGES : SubmissionConfigs.ATTACHMENTS, currentAttachments);
            await save();
            if (taskID) guildHolder.getBot().getTempDataStore().removeEntry(taskID);
            await submission.statusUpdated();

            if (interaction.isFromMessage()) {
                await (new EditInfoMultipleButton()).sendAttachmentEditButtons(submission, isImage, interaction);
            }

            const message = [`<@${interaction.user.id}> updated info for ${isImage ? 'image' : 'attachment'} **${escapeDiscordString(foundAttachment.name)}**:`];
            if (renamed) {
                message.push(`- Name changed: ${escapeDiscordString(oldFile.name)} → ${escapeDiscordString(foundAttachment.name)}`);
            }
            if (oldFile.description !== description) {
                message.push(`- Description ${description.length > 0 ? `set to: ${description}` : 'removed'}`);
            }
            if (ordinalClamped !== foundAttachmentIndex + 1) {
                message.push(`- Moved from position ${foundAttachmentIndex + 1} to ${ordinalClamped}`);
            }

            if (interaction.channel && interaction.channel.isSendable()) {
                await postActivity(guildHolder, interaction, interaction.channel, {
                    content: truncateStringWithEllipsis(message.join('\n'), 2000),
                    flags: [MessageFlags.SuppressNotifications, MessageFlags.SuppressEmbeds],
                    allowedMentions: { parse: [] }
                });
            }

        }

    }
}
