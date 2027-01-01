import { beginSelection, matchesPicker, selection, staleSelection } from "./FileSelection.js";
import { prepareReviewEdit } from "../../review/ReviewChange.js";
import { isFeatureOn } from "../../features/Features.js";
import { fileChoices } from "./PickerPages.js";
import { requireLimit } from "../../ui/DiscordLimits.js";
import { embedImageUrl } from "../../crea/PreviewImage.js";
import { clip, color } from "../../ui/Design.js";
import { ActionRowBuilder, AttachmentBuilder, ButtonInteraction, EmbedBuilder, Interaction, MessageFlags, ModalSubmitInteraction, StringSelectMenuBuilder, StringSelectMenuInteraction, StringSelectMenuOptionBuilder } from "discord.js";
import { GuildHolder } from "../../GuildHolder.js";
import { Menu } from "../../interface/Menu.js";
import { canEditSubmission, escapeDiscordString, reorderToPreserveOldOrder, replyEphemeral, replyReplace, truncateFileName, truncateStringWithEllipsis } from "../../utils/Util.js";
import { Submission } from "../../submissions/Submission.js";
import { SubmissionConfigs } from "../../submissions/SubmissionConfigs.js";
import { SetAttachmentsMenu } from "./SetAttachmentsMenu.js";
import { SkipImagesButton } from "../buttons/SkipImagesButton.js";
import { filterImages, getAttachmentDescriptionForMenus, getFileKey } from "../../utils/AttachmentUtils.js";
import { AddImageButton } from "../buttons/AddImageButton.js";
import { RefreshListButton } from "../buttons/RefreshListButton.js";
import { BaseAttachment } from "../../submissions/Attachment.js";
import { SetDescriptionButton } from "../buttons/SetDescriptionButton.js";
import { SkipDescriptionButton } from "../buttons/SkipDescriptionButton.js";
import { EditInfoMultipleButton } from "../buttons/EditInfoMultipleButton.js";
import { safeJoinPath } from "../../utils/SafePath.js";
import { Image } from "../../submissions/Image.js";
import { withSubmission } from "../../interaction/SubmissionGuard.js";
import { CustomIds } from "../CustomIds.js";

export class SetImagesMenu implements Menu {
    readonly customId = CustomIds.setImagesMenu;

    getID(): string {
        return this.customId.id;
    }

    getBuilder(imageAttachments: BaseAttachment[], currentImages: BaseAttachment[]): StringSelectMenuBuilder {
        const { items } = fileChoices(imageAttachments, currentImages, true);
        requireLimit(items.length, "There are no images to select yet.");
        return new StringSelectMenuBuilder()
            .setCustomId(this.customId.write())
            .setMinValues(0)
            .setMaxValues(Math.min(5, items.length))
            .setPlaceholder('Select images')
            .addOptions(
                items.map(image => {
                    const matching = currentImages.find(img => img.id === image.id);
                    return new StringSelectMenuOptionBuilder().setLabel(truncateFileName(matching ? matching.name : image.name, 50) || "Untitled")
                        .setValue(image.id)
                        .setDescription(truncateStringWithEllipsis(getAttachmentDescriptionForMenus(matching ?? image), 100) || "No description")
                        .setDefault(!!matching);
                })
            )
    }

    async picker(submission: Submission, page = 0) {
        const available = filterImages(await submission.getAttachments());
        const selected = submission.getConfigManager().getConfig(SubmissionConfigs.IMAGES) ?? [];
        const { items, nav, suffix } = fileChoices(available, selected, true, page);
        const menu = items.length ? this.getBuilder(items, selected).setPlaceholder("Select images" + suffix) : null;
        return { menu, nav };
    }

    async getBuilderOrNull(submission: Submission): Promise<StringSelectMenuBuilder | null> {
        return (await this.picker(submission)).menu;
    }

    async execute(guildHolder: GuildHolder, interaction: StringSelectMenuInteraction): Promise<void> {

        const submission = await withSubmission(guildHolder, interaction, canEditSubmission);
        if (!submission) return;


        if (submission.imagesProcessing) {
            replyEphemeral(interaction, 'Images are currently being processed. Please wait until they are done.');
            return;
        }

        if (interaction.values.includes('none')) {
            replyEphemeral(interaction, 'No files found')
            return
        }

        await interaction.deferUpdate();

        const attachments = await submission.getAttachments()

        const selected = selection(submission, true);
        if (!matchesPicker(interaction, selected)) {
            await replyEphemeral(interaction, staleSelection);
            return;
        }
        const currentImages = selected ?? [];
        const newImages: BaseAttachment[] = reorderToPreserveOldOrder(currentImages, interaction.values.map((value) => {
            const imageFound = currentImages.find(img => img.id === value);
            if (imageFound) {
                return imageFound;
            }

            const found = attachments.find(attachment => attachment.id === value);
            if (found) {
                return found;
            }
            return null;
        }).filter(o => !!o));

        requireLimit(newImages.length === interaction.values.length, "This image list changed. Refresh it and choose the images again.");
        const added: BaseAttachment[] = [];
        const removed: BaseAttachment[] = [];

        newImages.forEach((image) => {
            if (!currentImages.some(img => img.id === image.id)) {
                added.push(image);
            }
        });

        currentImages.forEach((image) => {
            if (!newImages.some(img => img.id === image.id)) {
                removed.push(image);
            }
        });

        if (selected !== null && added.length === 0 && removed.length === 0) {
            await interaction.editReply({});
            await interaction.followUp({
                content: 'No changes made to images.',
                flags: [MessageFlags.Ephemeral]
            });
            return;
        }

        const addedWithoutDescriptions = added.filter(img => !img.description || img.description.trim().length === 0);

        if (addedWithoutDescriptions.length > 0) {
            const { identifier, nextAttachment } = beginSelection(submission, true, addedWithoutDescriptions, newImages);
            const askButton = new SetDescriptionButton().getBuilder(nextAttachment.name, true, nextAttachment.id, identifier);
            const skipButton = new SkipDescriptionButton().getBuilder(true, nextAttachment.id, identifier, false);
            const row = new ActionRowBuilder().addComponents(askButton, skipButton);
            if (addedWithoutDescriptions.length > 1) {
                const skipAllButton = new SkipDescriptionButton().getBuilder(true, nextAttachment.id, identifier, true);
                row.addComponents(skipAllButton);
            }

            const embed = new EmbedBuilder().setColor(color.sand)
                .setTitle(truncateFileName(escapeDiscordString(nextAttachment.name), 256))
                .setDescription(clip(getAttachmentDescriptionForMenus(nextAttachment) || 'No description',4096))
                .setThumbnail(embedImageUrl(nextAttachment.url) ?? null);

            await interaction.editReply({
                content: `We've detected that you added ${addedWithoutDescriptions.length} image${addedWithoutDescriptions.length > 1 ? 's' : ''} without descriptions.` +
                    `\n\nSet a description for the image **${escapeDiscordString(nextAttachment.name)}**?`,
                components: [row as any],
                embeds: [embed],
            });
        } else {
            await SetImagesMenu.setAndReply(submission, interaction, newImages);
        }
    }

    public static async setAndReply(submission: Submission, interaction: StringSelectMenuInteraction | ModalSubmitInteraction | ButtonInteraction, newImages: BaseAttachment[]) {
        const before = selection(submission, true);
        await interaction.editReply({
            content: 'Processing images...',
            embeds: [],
            components: [],
            files: [],
        }).catch(() => { });
        if (selection(submission, true) !== before) {
            await interaction.editReply({ content: staleSelection });
            return;
        }

        const isFirstTime = submission.getConfigManager().getConfig(SubmissionConfigs.IMAGES) === null;
        const save = prepareReviewEdit(submission, interaction.user.id, "Images");
        try {
            newImages = await submission.processImages(newImages);
        } catch (error: any) {
            console.error('Error processing image:', error.message)
            await interaction.editReply('Error processing image: ' + error.message);
            return
        }
        await save();
        await this.sendImagesMenuAndButton(submission, interaction, true);

        const files = [];
        const embeds = [];
        const processedFolder = submission.getProcessedImagesFolder();
        for (const attachment of newImages) {
            const key = getFileKey(attachment, 'png');
            const processedPath = safeJoinPath(processedFolder, key)
            const file = new AttachmentBuilder(processedPath)
            files.push(file);

            const embed = new EmbedBuilder().setColor(color.sand)
                .setTitle(clip(escapeDiscordString(attachment.name) || "Image", 256))
                .setImage(`attachment://${key}`)

            if (attachment.description) {
                embed.setFooter({ text: clip(attachment.description, 2048) });
            }

            embeds.push(embed);
        }

        const row = newImages.length ? new ActionRowBuilder().addComponents(new EditInfoMultipleButton().getBuilder(true)) : null;

        const previewOnly = isFeatureOn(submission.getGuildHolder(), "panel");
        const uploaded = await interaction.followUp({
            content: newImages.length === 0 ? `<@${interaction.user.id}> marked this submission as containing no images` : `<@${interaction.user.id}> set main image${newImages.length > 1 ? 's' : ''} for submission`,
            embeds,
            files,
            flags: previewOnly ? MessageFlags.Ephemeral : MessageFlags.SuppressNotifications,

            allowedMentions: { parse: [] },
            components: row ? [row as any] : [],
        }).catch(() => null);

        if (!previewOnly && uploaded && uploaded.embeds.length === newImages.length) {
            for (let i = 0; i < newImages.length; i++) {
                const uploadedAttachmentEmbed = uploaded.embeds[i];
                if (uploadedAttachmentEmbed && uploadedAttachmentEmbed.title === clip(escapeDiscordString(newImages[i].name) || "Image", 256) && uploadedAttachmentEmbed.image?.url) {
                    const image = newImages[i] as Image;
                    image.processedUrl = uploadedAttachmentEmbed.image.url;
                }
            }
            await submission.save();
        }

        await submission.statusUpdated();

        if (isFirstTime) {
            await SetAttachmentsMenu.sendAttachmentsMenuAndButton(submission, interaction);
        }

        submission.checkReview()
    }

    public static async sendImagesMenuAndButton(submission: Submission, interaction: Interaction, useUpdate: boolean = false, page = 0) {
        if (page === 0) submission.clearAttachmentsCache();
        
        const { menu, nav } = await new SetImagesMenu().picker(submission, page);
        const images = submission.getConfigManager().getConfig(SubmissionConfigs.IMAGES);
        if (menu) {
            const rows = [new ActionRowBuilder().addComponents(menu)];
            const secondRow = new ActionRowBuilder().addComponents(new RefreshListButton().getBuilder(true), new AddImageButton().getBuilder());
            if (images === null) {
                secondRow.addComponents(new SkipImagesButton().getBuilder());
            } else if (images.length > 0) {
                secondRow.addComponents(new EditInfoMultipleButton().getBuilder(true));
            }
            if (nav.length) secondRow.addComponents(...nav);
            rows.push(secondRow);
            await replyReplace(useUpdate, interaction, `**Which images should appear?**\nSelect any images linked in the description here too. Upload missing images, then choose **Refresh**.`, rows as any)
        } else {
            const row = new ActionRowBuilder().addComponents(new RefreshListButton().getBuilder(true), new AddImageButton().getBuilder());
            if (images === null) {
                row.addComponents(new SkipImagesButton().getBuilder())
            } else if (images.length > 0) {
                row.addComponents(new EditInfoMultipleButton().getBuilder(true));
            }
            await replyReplace(useUpdate, interaction, `Upload an image here and choose **Refresh**, or select **No images**.`, [
                row as any
            ])
        }
    }

}
