import { ButtonBuilder, ButtonInteraction, ButtonStyle } from "discord.js";
import { GuildHolder } from "../../GuildHolder.js";
import { Button } from "../../interface/Button.js";
import { canEditSubmission, replyEphemeral } from "../../utils/Util.js";
import { EditRevisionModal } from "../modals/EditRevisionModal.js";
import { Revision } from "../../submissions/Revision.js";
import { withSubmission } from "../../interaction/SubmissionGuard.js";
import { CustomIds, type FixErrorsArgs } from "../CustomIds.js";
export class FixErrorsButton implements Button {
    readonly customId = CustomIds.fixErrorsButton;

    getID(): string {
        return this.customId.id;
    }

    getBuilder(revision: Revision, tempID: string): ButtonBuilder {
        return new ButtonBuilder()
            .setCustomId(this.customId.write({ revisionId: revision.id, tempId: tempID }))
            .setLabel('Fix errors')
            .setStyle(ButtonStyle.Primary);
    }

    async execute(guildHolder: GuildHolder, interaction: ButtonInteraction, { revisionId: revisionID, tempId: tempID }: FixErrorsArgs): Promise<void> {
        const submission = await withSubmission(guildHolder, interaction, canEditSubmission);
        if (!submission) return;

        const saved = guildHolder.getBot().getTempDataStore().getEntry(tempID)?.data;
        if (saved === undefined || (typeof saved !== "string" &&
            (saved?.kind !== "draft-part" || saved.revision !== revisionID || saved.owner !== interaction.user.id))) {
            await replyEphemeral(interaction, "This editing session expired. The draft is unchanged.");
            return;
        }
        const revision = await submission.getRevisionsManager().getRevisionById(revisionID);
        if (!revision) {
            await replyEphemeral(interaction, 'The draft changed. Reopen Edit Submission to make your changes to the latest text.');
            return
        }

        await interaction.showModal(new EditRevisionModal().getBuilder(guildHolder, revision, tempID))
    }
}
