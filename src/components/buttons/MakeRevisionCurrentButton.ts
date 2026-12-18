import { ButtonBuilder, ButtonInteraction, ButtonStyle } from "discord.js";
import { changeDefer } from "../../notify/ChangeReplies.js";
import { GuildHolder } from "../../GuildHolder.js";
import { Button } from "../../interface/Button.js";
import { canEditSubmission } from "../../utils/Util.js";
import { withSubmission } from "../../interaction/SubmissionGuard.js";
import { CustomIds } from "../CustomIds.js";


export class MakeRevisionCurrentButton implements Button {
    readonly customId = CustomIds.makeRevisionCurrentButton;

    getID(): string {
        return this.customId.id;
    }

    getBuilder(): ButtonBuilder {
        return new ButtonBuilder()
            .setCustomId(this.customId.write())
            .setLabel('Make Current')
            .setStyle(ButtonStyle.Primary)
    }

    async execute(guildHolder: GuildHolder, interaction: ButtonInteraction): Promise<void> {
        const submission = await withSubmission(guildHolder, interaction, canEditSubmission);
        if (!submission) return;

        await interaction.deferReply(changeDefer(guildHolder));

        const revision = await submission.getRevisionsManager().getRevisionForMessage(interaction.message.id)
        if (!revision) {
            interaction.editReply('Revision not found')
            return
        }

        // revision.references = await tagReferencesInSubmissionRecords(revision.records, revision.references, guildHolder, submission.getId()).catch(e => {
        //     console.error("Failed to tag references:", e)
        //     return [];
        // })

        await submission.getRevisionsManager().setCurrentRevision(revision.id);
        const channel = await submission.getSubmissionChannel();
        if (!channel) {
            interaction.editReply('Submission channel not found. Please try again later.');
            return;
        }

        const message = await channel.messages.fetch(revision.messageIds[revision.messageIds.length - 1] ?? revision.id);
        await interaction.editReply({
            content: `<@${interaction.user.id}> changed current revision to ${message.url}`
        });
        submission.statusUpdated();
    }
}