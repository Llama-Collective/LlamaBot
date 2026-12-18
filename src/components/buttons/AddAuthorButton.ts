import { ButtonBuilder, ButtonInteraction, ButtonStyle } from "discord.js";
import { GuildHolder } from "../../GuildHolder.js";
import { Button } from "../../interface/Button.js";
import { canEditSubmission, replyEphemeral } from "../../utils/Util.js";
import { AuthorModal } from "../modals/AuthorModal.js";
import { SubmissionConfigs } from "../../submissions/SubmissionConfigs.js";
import { withSubmission } from "../../interaction/SubmissionGuard.js";
import { CustomIds } from "../CustomIds.js";

export class AddAuthorButton implements Button {
    readonly customId = CustomIds.addAuthorButton;

    getID(): string {
        return this.customId.id;
    }

    getBuilder(): ButtonBuilder {
        return new ButtonBuilder()
            .setCustomId(this.customId.write())
            .setLabel('Add Author Not In List')
            .setStyle(ButtonStyle.Primary)
    }

    async execute(guildHolder: GuildHolder, interaction: ButtonInteraction): Promise<void> {
        const submission = await withSubmission(guildHolder, interaction, canEditSubmission);
        if (!submission) return;

        const authors = submission.getConfigManager().getConfig(SubmissionConfigs.AUTHORS) ?? await submission.getPotentialAuthorsFromMessageContent() ?? [];
        if (authors.length >= 25) {
            replyEphemeral(interaction, 'You cannot have more than 25 authors for a submission.');
            return;
        }

        const modal = new AuthorModal().getBuilder(authors.length + 1);
        await interaction.showModal(modal);
    }
}