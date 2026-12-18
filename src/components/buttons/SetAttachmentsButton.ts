import { ButtonBuilder, ButtonInteraction, ButtonStyle } from "discord.js";
import { GuildHolder } from "../../GuildHolder.js";
import { Button } from "../../interface/Button.js";
import { canEditSubmission } from "../../utils/Util.js";
import { SetAttachmentsMenu } from "../menus/SetAttachmentsMenu.js";
import { SetImagesMenu } from "../menus/SetImagesMenu.js";
import { SubmissionConfigs } from "../../submissions/SubmissionConfigs.js";
import { withSubmission } from "../../interaction/SubmissionGuard.js";
import { CustomIds } from "../CustomIds.js";

export class SetAttachmentsButton implements Button {
    readonly customId = CustomIds.setAttachmentsButton;

    getID(): string {
        return this.customId.id;
    }

    getBuilder(isSet: boolean): ButtonBuilder {
        return new ButtonBuilder()
            .setCustomId(this.customId.write())
            .setLabel(isSet ? "Change Attachments" : "Set Attachments")
            .setStyle(isSet ? ButtonStyle.Secondary : ButtonStyle.Primary);
    }

    async execute(guildHolder: GuildHolder, interaction: ButtonInteraction): Promise<void> {
        const submission = await withSubmission(guildHolder, interaction, canEditSubmission);
        if (!submission) return;


        const config = submission.getConfigManager();
        // Once both are set, images have a button of their own ("Change Images"), so this changes attachments only.
        if (config.getConfig(SubmissionConfigs.ATTACHMENTS) !== null && config.getConfig(SubmissionConfigs.IMAGES) !== null) {
            await SetAttachmentsMenu.sendAttachmentsMenuAndButton(submission, interaction);
            return;
        }
        // Setting them the first time: images, then attachments.
        const shouldAlsoAskAttachments = config.getConfig(SubmissionConfigs.IMAGES) !== null;
        await SetImagesMenu.sendImagesMenuAndButton(submission, interaction);
        if (shouldAlsoAskAttachments) {
            await SetAttachmentsMenu.sendAttachmentsMenuAndButton(submission, interaction);
        }

    }
}