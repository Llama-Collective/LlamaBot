import { ButtonBuilder, ButtonInteraction, ButtonStyle } from "discord.js";
import { GuildHolder } from "../../GuildHolder.js";
import { Button } from "../../interface/Button.js";
import { canEditSubmission, replyEphemeral } from "../../utils/Util.js";
import { EditRevisionModal } from "../modals/EditRevisionModal.js";
import { withSubmission } from "../../interaction/SubmissionGuard.js";
import { currentDraftLink } from "../../submissions/sections/PanelViews.js";
import { CustomIds } from "../CustomIds.js";
export class EditSubmissionButton implements Button {
    readonly customId = CustomIds.editSubmissionButton;

    getID(): string {
        return this.customId.id;
    }

    getBuilder(): ButtonBuilder {
        return new ButtonBuilder()
            .setCustomId(this.customId.write())
            .setLabel('Edit Submission')
            .setStyle(ButtonStyle.Primary);
    }

    async execute(guildHolder: GuildHolder, interaction: ButtonInteraction): Promise<void> {
        const submission = await withSubmission(guildHolder, interaction, canEditSubmission);
        if (!submission) return;

        const revision = await submission.getRevisionsManager().getDraft();
        if (!revision) {
            await replyEphemeral(interaction, 'The draft is unavailable.');
            return
        }

        if (!revision.messageIds.includes(interaction.message.id)) return currentDraftLink(guildHolder, interaction);
        await interaction.showModal(new EditRevisionModal().getBuilder(guildHolder, revision))
    }
}
