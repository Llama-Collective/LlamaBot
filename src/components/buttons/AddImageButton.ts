import { ButtonBuilder, ButtonInteraction, ButtonStyle } from "discord.js";
import { GuildHolder } from "../../GuildHolder.js";
import { Button } from "../../interface/Button.js";
import { canEditSubmission, replyEphemeral } from "../../utils/Util.js";
import { AddImageModal } from "../modals/AddImageModal.js";
import { SubmissionConfigs } from "../../submissions/SubmissionConfigs.js";
import { withSubmission } from "../../interaction/SubmissionGuard.js";
import { CustomIds } from "../CustomIds.js";

export class AddImageButton implements Button {
    readonly customId = CustomIds.addImageButton;

    getID(): string {
        return this.customId.id;
    }

    getBuilder(): ButtonBuilder {
        return new ButtonBuilder()
            .setCustomId(this.customId.write())
            .setLabel('Add Image Not In List')
            .setStyle(ButtonStyle.Primary)
    }

    async execute(guildHolder: GuildHolder, interaction: ButtonInteraction): Promise<void> {
        const submission = await withSubmission(guildHolder, interaction, canEditSubmission);
        if (!submission) return;

        // check if images exceed 5
        if ((submission.getConfigManager().getConfig(SubmissionConfigs.IMAGES) || []).length >= 5) {
            replyEphemeral(interaction, 'You cannot add more than 5 images to a submission!');
            return;
        }

        const imagesCount = (submission.getConfigManager().getConfig(SubmissionConfigs.IMAGES) || []).length;
        const modal = new AddImageModal().getBuilder(imagesCount + 1);
        await interaction.showModal(modal);
    }
}