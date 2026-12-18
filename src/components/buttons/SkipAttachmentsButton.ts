import { ButtonBuilder, ButtonInteraction, ButtonStyle } from "discord.js";
import { changeReply } from "../../notify/ChangeReplies.js";
import { GuildHolder } from "../../GuildHolder.js";
import { Button } from "../../interface/Button.js";
import { canEditSubmission, replyEphemeral } from "../../utils/Util.js";
import { SubmissionConfigs } from "../../submissions/SubmissionConfigs.js";
import { withSubmission } from "../../interaction/SubmissionGuard.js";
import { CustomIds } from "../CustomIds.js";

export class SkipAttachmentsButton implements Button {
    readonly customId = CustomIds.skipAttachmentsButton;

    getID(): string {
        return this.customId.id;
    }

    getBuilder(): ButtonBuilder {
        return new ButtonBuilder()
            .setCustomId(this.customId.write())
            .setLabel('Skip Attachments')
            .setStyle(ButtonStyle.Danger);
    }

    async execute(guildHolder: GuildHolder, interaction: ButtonInteraction): Promise<void> {
        const submission = await withSubmission(guildHolder, interaction, canEditSubmission);
        if (!submission) return;

        if (submission.attachmentsProcessing) {
            replyEphemeral(interaction, 'Attachments are currently being processed. Please wait until they are done.');
            return;
        }

        const attachments = submission.getConfigManager().getConfig(SubmissionConfigs.ATTACHMENTS);
        if (attachments !== null) {
            replyEphemeral(interaction, 'Other attachments are already set for this submission');
            return;
        } else {
            submission.getConfigManager().setConfig(SubmissionConfigs.ATTACHMENTS, []);
            await interaction.reply(changeReply(guildHolder, {
                content: `<@${interaction.user.id}> skipped setting other attachments for this submission. You can still add attachments later.`,
            }));
        }

        await submission.statusUpdated();
        submission.checkReview()
    }

}