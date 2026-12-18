import { ButtonBuilder, ButtonInteraction, ButtonStyle } from "discord.js";
import { GuildHolder } from "../../GuildHolder.js";
import { Button } from "../../interface/Button.js";
import { canEditSubmission } from "../../utils/Util.js";
import { SetAttachmentsMenu } from "../menus/SetAttachmentsMenu.js";
import { SetImagesMenu } from "../menus/SetImagesMenu.js";
import { withSubmission } from "../../interaction/SubmissionGuard.js";
import { CustomIds } from "../CustomIds.js";

export class RefreshListButton implements Button {
    readonly customId = CustomIds.refreshListButton;

    getID(): string {
        return this.customId.id;
    }

    getBuilder(isImages: boolean): ButtonBuilder {
        return new ButtonBuilder()
            .setCustomId(this.customId.write(isImages))
            .setLabel("Refresh List")
            .setStyle(ButtonStyle.Success);
    }

    async execute(guildHolder: GuildHolder, interaction: ButtonInteraction, isImages: boolean): Promise<void> {
        const submission = await withSubmission(guildHolder, interaction, canEditSubmission);
        if (!submission) return;

        submission.clearAttachmentsCache();


        if (isImages) {
            await SetImagesMenu.sendImagesMenuAndButton(submission, interaction, true);
        } else {
            await SetAttachmentsMenu.sendAttachmentsMenuAndButton(submission, interaction, true);
        }
        

    }
}