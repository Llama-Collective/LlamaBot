import { ButtonBuilder, ButtonInteraction, ButtonStyle } from "discord.js";
import { GuildHolder } from "../../GuildHolder.js";
import { Button } from "../../interface/Button.js";
import { canEditSubmission } from "../../utils/Util.js";
import { withSubmission } from "../../interaction/SubmissionGuard.js";
import { CustomIds } from "../CustomIds.js";
import { RenameModal } from "../modals/RenameModal.js";

/**
 * "Rename": the submission's name is its thread's, and Discord lets only the thread's owner and moderators rename a
 * thread. This lets anyone who may edit the post (co-authors, endorsers, editors) rename it, through the bot.
 */
export class RenameButton implements Button {
    readonly customId = CustomIds.renameButton;

    getID(): string {
        return this.customId.id;
    }

    getBuilder(): ButtonBuilder {
        return new ButtonBuilder()
            .setCustomId(this.customId.write())
            .setLabel("Rename")
            .setStyle(ButtonStyle.Secondary);
    }

    async execute(guildHolder: GuildHolder, interaction: ButtonInteraction): Promise<void> {
        const submission = await withSubmission(guildHolder, interaction, canEditSubmission);
        if (!submission) return;
        const thread = await submission.getSubmissionChannel(true).catch(() => null);
        await interaction.showModal(new RenameModal().getBuilder(thread?.name ?? ""));
    }
}
