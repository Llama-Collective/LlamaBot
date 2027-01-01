import { authorControl, authorIndex } from "../AuthorControls.js";
import { ButtonBuilder, ButtonInteraction, ButtonStyle } from "discord.js";
import { GuildHolder } from "../../GuildHolder.js";
import { Button } from "../../interface/Button.js";
import { canEditSubmission, getAuthorName, replyEphemeral, truncateStringWithEllipsis } from "../../utils/Util.js";
import { Author } from "../../submissions/Author.js";
import { SubmissionConfigs } from "../../submissions/SubmissionConfigs.js";
import { AuthorModal } from "../modals/AuthorModal.js";
import { withSubmission } from "../../interaction/SubmissionGuard.js";
import { CustomIds } from "../CustomIds.js";

export class EditAuthorButton implements Button {
    readonly customId = CustomIds.editAuthorButton;

    getID(): string {
        return this.customId.id;
    }

    getBuilder(author: Author): ButtonBuilder {
        return new ButtonBuilder()
            .setCustomId(this.customId.write(authorControl(author)))
            .setLabel(truncateStringWithEllipsis(`Edit: ${getAuthorName(author)}` , 80))
            .setStyle( ButtonStyle.Secondary);
    }

    async execute(guildHolder: GuildHolder, interaction: ButtonInteraction, key: string): Promise<void> {
        const submission = await withSubmission(guildHolder, interaction, canEditSubmission);
        if (!submission) return;

        const authors = submission.getConfigManager().getConfig(SubmissionConfigs.AUTHORS) || [];
        const authorToEdit = authorIndex(authors, key);
        if (authorToEdit === -1) {
            replyEphemeral(interaction, 'Author not found');
            return;
        }

        const modal = new AuthorModal().getBuilder(authorToEdit + 1, authors[authorToEdit], authors.length);
        await interaction.showModal(modal);
    }
}
