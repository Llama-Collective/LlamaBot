import { ButtonBuilder, ButtonInteraction, ButtonStyle } from "discord.js";
import { changeReply } from "../../notify/ChangeReplies.js";
import { GuildHolder } from "../../GuildHolder.js";
import { Button } from "../../interface/Button.js";
import { canEditSubmission, replyEphemeral } from "../../utils/Util.js";
import { SubmissionConfigs } from "../../submissions/SubmissionConfigs.js";
import { SetAttachmentsMenu } from "../menus/SetAttachmentsMenu.js";
import { withSubmission } from "../../interaction/SubmissionGuard.js";
import { CustomIds } from "../CustomIds.js";

export class SkipImagesButton implements Button {
    readonly customId = CustomIds.skipImagesButton;

    getID(): string {
        return this.customId.id;
    }

    getBuilder(): ButtonBuilder {
        return new ButtonBuilder()
            .setCustomId(this.customId.write())
            .setLabel('Skip Images')
            .setStyle(ButtonStyle.Danger);
    }

    async execute(guildHolder: GuildHolder, interaction: ButtonInteraction): Promise<void> {
        const submission = await withSubmission(guildHolder, interaction, canEditSubmission);
        if (!submission) return;


        const images = submission.getConfigManager().getConfig(SubmissionConfigs.IMAGES);
        if (images !== null) {
            replyEphemeral(interaction, 'Images are already set for this submission');
            return;
        } else {
            submission.getConfigManager().setConfig(SubmissionConfigs.IMAGES, []);
            await interaction.reply(changeReply(guildHolder, {
                content: `<@${interaction.user.id}> skipped setting images for this submission. You can still add images later.`,
            }));
        }

        await submission.statusUpdated();
        await SetAttachmentsMenu.sendAttachmentsMenuAndButton(submission, interaction);
        submission.checkReview()
    }

}