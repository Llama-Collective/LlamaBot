import { ButtonBuilder, ButtonInteraction, ButtonStyle } from "discord.js";
import { GuildHolder } from "../../GuildHolder.js";
import { Button } from "../../interface/Button.js";
import { canEditSubmission } from "../../utils/Util.js";
import { SetImagesMenu } from "../menus/SetImagesMenu.js";
import { withSubmission } from "../../interaction/SubmissionGuard.js";
import { CustomIds } from "../CustomIds.js";

/** "Change Images", shown beside "Change Attachments" once both are set: the images menu alone. */
export class SetImagesButton implements Button {
    readonly customId = CustomIds.setImagesButton;

    getID(): string {
        return this.customId.id;
    }

    getBuilder(): ButtonBuilder {
        return new ButtonBuilder()
            .setCustomId(this.customId.write())
            .setLabel("Change images")
            .setStyle(ButtonStyle.Secondary);
    }

    async execute(guildHolder: GuildHolder, interaction: ButtonInteraction): Promise<void> {
        const submission = await withSubmission(guildHolder, interaction, canEditSubmission);
        if (!submission) return;
        await SetImagesMenu.sendImagesMenuAndButton(submission, interaction);
    }
}
