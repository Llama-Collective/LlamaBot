import { editOptions } from "../menus/PickerPages.js";
import { ButtonBuilder, ButtonInteraction, ButtonStyle, MessageFlags, ModalMessageModalSubmitInteraction } from "discord.js";
import { GuildHolder } from "../../GuildHolder.js";
import { Button } from "../../interface/Button.js";
import { canEditSubmission, replyEphemeral } from "../../utils/Util.js";
import { SubmissionConfigs } from "../../submissions/SubmissionConfigs.js";
import { Submission } from "../../submissions/Submission.js";
import { EditAuthorButton } from "./EditAuthorButton.js";
import { withSubmission } from "../../interaction/SubmissionGuard.js";
import { CustomIds } from "../CustomIds.js";

export class EditAuthorsButton implements Button {
    readonly customId = CustomIds.editAuthorsButton;

    getID(): string {
        return this.customId.id;
    }

    getBuilder(): ButtonBuilder {
        return new ButtonBuilder().setCustomId(this.customId.write()).setLabel("Edit authors").setStyle(ButtonStyle.Secondary);
    }

    async execute(guildHolder: GuildHolder, interaction: ButtonInteraction): Promise<void> {
        const submission = await withSubmission(guildHolder, interaction, canEditSubmission);
        if (!submission) return;

        await this.sendAuthorEditButtons(submission, interaction);
    }

    public async sendAuthorEditButtons(
        submission: Submission,
        interaction: ButtonInteraction | ModalMessageModalSubmitInteraction,
        requested = 0
    ): Promise<void> {
        const currentAuthors = submission.getConfigManager().getConfig(SubmissionConfigs.AUTHORS) || [];

        if (currentAuthors.length === 0) {
            replyEphemeral(interaction, `There are no authors set for this submission.`);
            return;
        }

        const reply = editOptions(
            "Which author would you like to edit?",
            "edit-credits",
            currentAuthors,
            (author) => new EditAuthorButton().getBuilder(author),
            requested
        );
        if (interaction.deferred) await interaction.editReply(reply);
        else if (interaction.isModalSubmit()) await interaction.update(reply);
        else await interaction.reply({ ...reply, flags: MessageFlags.Ephemeral });
    }
}
