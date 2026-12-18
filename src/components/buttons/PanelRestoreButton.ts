import { ButtonBuilder, ButtonInteraction, ButtonStyle, MessageFlags } from "discord.js";
import type { GuildHolder } from "../../GuildHolder.js";
import type { Button } from "../../interface/Button.js";
import { answerEphemeral } from "../../interaction/Reply.js";
import { canEditSubmission } from "../../permissions/Permissions.js";
import { RevisionType } from "../../submissions/Revision.js";
import { postRevision } from "../../submissions/RevisionPosting.js";
import { recordLook } from "../../submissions/sections/LastLooked.js";
import { PanelIds } from "../../submissions/sections/PanelIds.js";
import { panelSubmission, revisionNumberOf } from "../../submissions/sections/PanelViews.js";

/**
 * Restore (plan §11.3 A, flag `panel`): makes an old revision's text the post again, as a new current revision made
 * from the current one, so the history keeps every step and a restore can itself be undone. Needs edit permission.
 */
export class PanelRestoreButton implements Button<string> {
    readonly customId = PanelIds.restoreButton;

    getID(): string {
        return this.customId.id;
    }

    getBuilder(revisionId: string): ButtonBuilder {
        return new ButtonBuilder().setCustomId(this.customId.write(revisionId)).setLabel("Restore").setStyle(ButtonStyle.Primary);
    }

    async execute(guildHolder: GuildHolder, interaction: ButtonInteraction, revisionId: string): Promise<void> {
        const submission = await panelSubmission(guildHolder, interaction);
        if (!submission) return;
        recordLook(submission, interaction.user.id);
        if (!canEditSubmission(interaction, submission)) {
            await answerEphemeral(interaction, "You do not have permission to use this!");
            return;
        }
        const revisions = submission.getRevisionsManager();
        const revision = await revisions.getRevisionById(revisionId);
        const number = revisionNumberOf(submission, revisionId);
        if (!revision || number === 0) {
            await answerEphemeral(interaction, "That revision could not be found.");
            return;
        }
        const current = revisions.getCurrentRevision();
        if (current?.id === revisionId) {
            await answerEphemeral(interaction, `rev ${number} is already the current revision.`);
            return;
        }
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        try {
            const restored = await postRevision(submission, {
                type: RevisionType.Manual,
                parentRevision: current?.id ?? revisionId,
                timestamp: Date.now(),
                records: revision.records,
                styles: revision.styles,
                references: revision.references,
            }, { by: interaction.user.id, source: "restore", summary: `restored rev ${number}` }, true);
            await interaction.editReply({ content: `Restored rev ${number} as rev ${revisionNumberOf(submission, restored.id)}.` });
        } catch (error) {
            console.error("Failed to restore a revision:", error);
            await interaction.editReply({ content: "The revision could not be restored." });
            return;
        }
        submission.statusUpdated();
    }
}
