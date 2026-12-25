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
            .setLabel(isSet ? "Change attachments" : "Choose files")
            .setStyle(isSet ? ButtonStyle.Secondary : ButtonStyle.Primary);
    }

    async execute(guildHolder: GuildHolder, interaction: ButtonInteraction): Promise<void> {
        const submission = await withSubmission(guildHolder, interaction, canEditSubmission);
        if (!submission) return;


        const config = submission.getConfigManager();
        // The current checklist step already tells the person which picker will open.
        if (config.getConfig(SubmissionConfigs.IMAGES) === null) {
            await SetImagesMenu.sendImagesMenuAndButton(submission, interaction);
        } else {
            await SetAttachmentsMenu.sendAttachmentsMenuAndButton(submission, interaction);
        }
    }
}
