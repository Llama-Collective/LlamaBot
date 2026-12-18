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


        const shouldAlsoAskAttachments = submission.getConfigManager().getConfig(SubmissionConfigs.IMAGES) !== null;
        await SetImagesMenu.sendImagesMenuAndButton(submission, interaction);
        if (shouldAlsoAskAttachments) {
            await SetAttachmentsMenu.sendAttachmentsMenuAndButton(submission, interaction);
        }

    }
}