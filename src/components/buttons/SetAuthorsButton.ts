import { ButtonBuilder, ButtonInteraction, ButtonStyle } from "discord.js";
import { GuildHolder } from "../../GuildHolder.js";
import { Button } from "../../interface/Button.js";
import { canEditSubmission, replyEphemeral } from "../../utils/Util.js";
import { SetAuthorsMenu } from "../menus/SetAuthorsMenu.js";
import { withSubmission } from "../../interaction/SubmissionGuard.js";
import { CustomIds } from "../CustomIds.js";

export class SetAuthorsButton implements Button {
    readonly customId = CustomIds.setAuthorsButton;

    getID(): string {
        return this.customId.id;
    }

    getBuilder(isSet: boolean): ButtonBuilder {
        return new ButtonBuilder()
            .setCustomId(this.customId.write(isSet))
            .setLabel(isSet ? 'Change Authors' : 'Let\'s Start!')
            .setStyle(isSet ? ButtonStyle.Secondary : ButtonStyle.Primary)
    }


    async execute(guildHolder: GuildHolder, interaction: ButtonInteraction, isSet: boolean): Promise<void> {
        const submission = await withSubmission(guildHolder, interaction, null);
        if (!submission) return;

        if (!isSet) {
            submission.checkLLMExtraction();
        }

        if (
            !canEditSubmission(interaction, submission)
        ) {
            replyEphemeral(interaction, 'You do not have permission to use this!')
            return;
        }

        await SetAuthorsMenu.sendAuthorsMenuAndButton(submission, interaction, false);
    }

}