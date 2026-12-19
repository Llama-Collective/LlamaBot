import { prepareReviewEdit } from "../../review/ReviewChange.js";
import { fileChoices } from "./PickerPages.js";
import { requireLimit } from "../../ui/DiscordLimits.js";
import { embedImageUrl } from "../../crea/PreviewImage.js";
import { clip, color } from "../../ui/Design.js";
import { ActionRowBuilder, ButtonInteraction, EmbedBuilder, Interaction, MessageFlags, ModalSubmitInteraction, StringSelectMenuBuilder, StringSelectMenuInteraction, StringSelectMenuOptionBuilder } from "discord.js";
import { editReceipt, privateReceipt } from "../../notify/ChangeReplies.js";
import { GuildHolder } from "../../GuildHolder.js";
import { Menu } from "../../interface/Menu.js";
import { canEditSubmission, escapeDiscordString, formatSize, reorderToPreserveOldOrder, replyEphemeral, replyReplace, splitIntoChunks, truncateFileName, truncateStringWithEllipsis } from "../../utils/Util.js";
import { Submission } from "../../submissions/Submission.js";
import { SubmissionConfigs } from "../../submissions/SubmissionConfigs.js";
import { Attachment, AttachmentAskDescriptionData } from "../../submissions/Attachment.js";
import { SkipAttachmentsButton } from "../buttons/SkipAttachmentsButton.js";
import { filterAttachments, getAttachmentDescriptionForMenus, getAttachmentsSetMessage, isAttachmentImage } from "../../utils/AttachmentUtils.js";
import { zipPreviews } from "../../candidates/ZipPreview.js";
import { AddAttachmentButton } from "../buttons/AddAttachmentButton.js";
import { RefreshListButton } from "../buttons/RefreshListButton.js";
import { SetDescriptionButton } from "../buttons/SetDescriptionButton.js";
import { SkipDescriptionButton } from "../buttons/SkipDescriptionButton.js";
import { EditInfoMultipleButton } from "../buttons/EditInfoMultipleButton.js";
import { GuildConfigs } from "../../config/GuildConfigs.js";
import { withSubmission } from "../../interaction/SubmissionGuard.js";
import { CustomIds } from "../CustomIds.js";
import { Notifier } from "../../notify/Notifier.js";

export class SetAttachmentsMenu implements Menu {
    readonly customId = CustomIds.setAttachmentsMenu;

    getID(): string {
        return this.customId.id;
    }

    getBuilder(fileAttachments: Attachment[], currentFiles: Attachment[], previews = new Map<string, { name: string; summary: string }>()): StringSelectMenuBuilder {
        const { items } = fileChoices(fileAttachments, currentFiles, false);
        requireLimit(items.length, "There are no files to select yet.");
        return new StringSelectMenuBuilder()
            .setCustomId(this.customId.write())
            .setMinValues(0)
            .setMaxValues(Math.min(10, items.length))
            .setPlaceholder('Select files')
            .addOptions(
                items.map(file => {
                    const matching = currentFiles.find(att => att.id === file.id);
                    const preview = matching ? undefined : previews.get(file.id);
                    return new StringSelectMenuOptionBuilder().setLabel(truncateFileName(matching?.name ?? preview?.name ?? file.name, 50) || "Untitled")
                        .setValue(file.id)
                        .setDescription(truncateStringWithEllipsis(preview?.summary || getAttachmentDescriptionForMenus(matching ?? file), 100) || "No description")
                        .setDefault(!!matching);
                })
            )
    }

    async picker(submission: Submission, page = 0) {
        const available = filterAttachments(await submission.getAttachments());
        const selected = submission.getConfigManager().getConfig(SubmissionConfigs.ATTACHMENTS) ?? [];
        const { items, nav, suffix } = fileChoices(available, selected, false, page);
        const menu = items.length ? this.getBuilder(items, selected, zipPreviews(submission)).setPlaceholder("Select files" + suffix) : null;
        return { menu, nav };
    }

    async getBuilderOrNull(submission: Submission): Promise<StringSelectMenuBuilder | null> {
        return (await this.picker(submission)).menu;
    }

    async execute(guildHolder: GuildHolder, interaction: StringSelectMenuInteraction): Promise<void> {
        const submission = await withSubmission(guildHolder, interaction, canEditSubmission);
        if (!submission) return;

        if (submission.attachmentsProcessing) {
            replyEphemeral(interaction, 'Attachments are currently being processed. Please wait until they are done.');
            return;
        }

        if (interaction.values.includes('none')) {
            replyEphemeral(interaction, 'No files found')
            return
        }

        await interaction.deferUpdate()
        const attachments = await submission.getAttachments()
        const currentAttachments = submission.getConfigManager().getConfig(SubmissionConfigs.ATTACHMENTS) ?? [];
        const previews = zipPreviews(submission);
        const newAttachments = reorderToPreserveOldOrder(currentAttachments, interaction.values.map(id => {
            const current = currentAttachments.find(attachment => attachment.id === id);
            if (current) return current;
            const file = attachments.find(attachment => attachment.id === id);
            const preview = previews.get(id);
            return file && preview ? { ...file, name: preview.name } : file;
        }).filter(o => !!o));

        requireLimit(newAttachments.length === interaction.values.length, "This file list changed. Refresh it and choose the files again.");
        const addedAttachmentsWithoutDescriptions = newAttachments.filter(newAtt => {
            return (!newAtt.description || newAtt.description === "(no content)") && !currentAttachments.some(currAtt => currAtt.id === newAtt.id);
        });

        if (addedAttachmentsWithoutDescriptions.length > 0) {
            const data: AttachmentAskDescriptionData = {
                areImages: false,
                toAsk: addedAttachmentsWithoutDescriptions,
                toSet: newAttachments
            }

            const identifier = guildHolder.getBot().getTempDataStore().getNewId();
            guildHolder.getBot().getTempDataStore().addEntry(identifier, data, 30 * 60 * 1000); // 30 minutes


            const nextAttachment = data.toAsk[0];
            const askButton = new SetDescriptionButton().getBuilder(nextAttachment.name, false, nextAttachment.id, identifier);
            const skipButton = new SkipDescriptionButton().getBuilder(false, nextAttachment.id, identifier, false);
            const row = new ActionRowBuilder().addComponents(askButton, skipButton);
            if (addedAttachmentsWithoutDescriptions.length > 1) {
                const skipAllButton = new SkipDescriptionButton().getBuilder(false, nextAttachment.id, identifier, true);
                row.addComponents(skipAllButton);
            }
            const embed = new EmbedBuilder().setColor(color.sand)
                .setTitle(truncateFileName(escapeDiscordString(nextAttachment.name), 256))
                .setDescription(clip(getAttachmentDescriptionForMenus(nextAttachment) || 'No description',4096));

            // check if image is a png/jpg/jpeg/gif and add as embed image
            if (isAttachmentImage(nextAttachment)) {
                embed.setThumbnail(embedImageUrl(nextAttachment.url) ?? null);
            }

            await interaction.editReply({
                content: `We've detected that you added ${addedAttachmentsWithoutDescriptions.length} attachment${addedAttachmentsWithoutDescriptions.length > 1 ? 's' : ''} without descriptions.` +
                    `\n\nSet a description for the attachment **${escapeDiscordString(nextAttachment.name)}**?`,
                components: [row as any],
                embeds: [embed]
            });
        } else {
            await SetAttachmentsMenu.setAttachmentsAndSetResponse(submission, newAttachments, interaction);
        }
    }

    public static async setAttachmentsAndSetResponse(submission: Submission, newAttachments: Attachment[], interaction: StringSelectMenuInteraction | ModalSubmitInteraction | ButtonInteraction): Promise<void> {
        await interaction.editReply({
            content: 'Processing attachments...',
            embeds: [],
            components: [],
            files: [],
        }).catch(() => { });

        const save = prepareReviewEdit(submission, interaction.user.id, "Files");
        submission.getConfigManager().setConfig(SubmissionConfigs.ATTACHMENTS, newAttachments);
        try {
            await submission.processAttachments()
        } catch (error: any) {
            console.error('Error processing attachments:', error)
            await interaction.editReply({
                content: 'Failed to process attachments: ' + error.message,
                flags: MessageFlags.SuppressEmbeds
            });
            return;
        }

        if (submission.shouldOptimizeAttachments()) {
            await interaction.editReply({
                content: 'Optimizing WDLs, this may take a while...',
                embeds: [],
                components: [],
                files: [],
            }).catch(() => { });
            try {
                await submission.optimizeAttachments()
            } catch (error: any) {
                console.error('Error optimizing attachments:', error)
                await interaction.editReply({
                    content: 'Failed to optimize attachments: ' + error.message,
                    flags: MessageFlags.SuppressEmbeds
                });
                return;
            }
        }

        const newAttachmentsProcessed = submission.getConfigManager().getConfig(SubmissionConfigs.ATTACHMENTS) ?? [];

        await save();

        const rows: ActionRowBuilder<any>[] = [];

        if (newAttachmentsProcessed.length > 0) {
            rows.push(new ActionRowBuilder().addComponents(new EditInfoMultipleButton().getBuilder(false)));
        }

        let description = `Attachments set by <@${interaction.user.id}>:\n\n` + getAttachmentsSetMessage(newAttachmentsProcessed, {
            serverId: submission.getGuildHolder().getGuild().id,
            submissionId: submission.getId(),
        });

        const split = splitIntoChunks(description, 2000);

        await this.sendAttachmentsMenuAndButton(submission, interaction, true);

        const holder = submission.getGuildHolder();
        await interaction.followUp(editReceipt(holder, {
            content: split[0],
            flags: [MessageFlags.SuppressEmbeds, MessageFlags.SuppressNotifications],
            allowedMentions: { parse: [] },
            components: split.length === 1 ? rows : []
        }));


        for (let i = 1; i < split.length; i++) {
            if (privateReceipt(holder)) {
                // quietBot: the rest of the list goes to the person who set it, like its first part.
                await interaction.followUp(editReceipt(holder, {
                    content: split[i],
                    flags: [MessageFlags.SuppressEmbeds],
                    components: i === split.length - 1 ? rows : []
                }));
                continue;
            }
            if (!interaction.channel || !interaction.channel.isSendable()) continue;
            await Notifier.send('activity', interaction.channel, {
                content: split[i],
                flags: [MessageFlags.SuppressEmbeds, MessageFlags.SuppressNotifications],
                allowedMentions: { parse: [] },
                components: i === split.length - 1 ? rows : []
            })
        }

        const sizeWarningThreshold = submission.getGuildHolder().getConfigManager().getConfig(GuildConfigs.ATTACHMENT_SIZE_WARNING_THRESHOLD);
        const largeAttachments = newAttachmentsProcessed.filter(att => att.size && att.size >= sizeWarningThreshold);
        if (largeAttachments.length > 0) {
            let warningMessage = `⚠️ **Warning:** The following attachment${largeAttachments.length > 1 ? 's are' : ' is'} quite large (over ${formatSize(sizeWarningThreshold)}):\n`;
            largeAttachments.forEach(att => {
                warningMessage += `- ${escapeDiscordString(att.name)} (${formatSize(att.size || 0)})\n`;
            });
            warningMessage += `\nLarge attachments may contribute to Github's rate limits. Consider optimizing them or using external hosting services for very large files (EG mediafire or YouTube).`;
            await interaction.followUp(editReceipt(holder, {
                content: warningMessage,
                flags: [MessageFlags.SuppressEmbeds],
                allowedMentions: { parse: [] },
            }));
        }

        await submission.statusUpdated();
        submission.checkReview();
    }

    public static async sendAttachmentsMenuAndButton(submission: Submission, interaction: Interaction, useUpdate: boolean = false, page = 0) {
        if (page === 0) submission.clearAttachmentsCache();

        const { menu, nav } = await new SetAttachmentsMenu().picker(submission, page);
        const attachments = submission.getConfigManager().getConfig(SubmissionConfigs.ATTACHMENTS);
        if (menu) {
            const rows = [new ActionRowBuilder().addComponents(menu)];
            const secondRow = new ActionRowBuilder().addComponents(new RefreshListButton().getBuilder(false), new AddAttachmentButton().getBuilder());
            if (attachments === null) {
                secondRow.addComponents(new SkipAttachmentsButton().getBuilder())
            } else if ( attachments.length > 0) {
                secondRow.addComponents(new EditInfoMultipleButton().getBuilder(false));
            }

            if (nav.length) secondRow.addComponents(...nav);
            rows.push(secondRow);
            await replyReplace(useUpdate, interaction, `**Which files go with it?**\nI’ll check ZIPs for Crea sessions and world downloads. Choose **Refresh** after uploading.`, rows);
        } else {
            const row = new ActionRowBuilder().addComponents(new RefreshListButton().getBuilder(false), new AddAttachmentButton().getBuilder());
            if (attachments === null) {
                row.addComponents(new SkipAttachmentsButton().getBuilder())
            } else if ( attachments.length > 0) {
                row.addComponents(new EditInfoMultipleButton().getBuilder(false));
            }

            await replyReplace(useUpdate, interaction, `Upload a file here and choose **Refresh**, or select **No files**.`, [
                row as any
            ])
        }
    }
}
