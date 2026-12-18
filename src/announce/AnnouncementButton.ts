import { ActionRowBuilder, ButtonBuilder, ButtonStyle, type ButtonInteraction } from "discord.js";
import { bare } from "../components/CustomIds.js";
import { PublishAddSummaryModal } from "../components/modals/PublishAddSummaryModal.js";
import type { GuildHolder } from "../GuildHolder.js";
import type { Button } from "../interface/Button.js";
import { answerEphemeral } from "../interaction/Reply.js";
import { withSubmission } from "../interaction/SubmissionGuard.js";
import { canPublishSubmission } from "../permissions/Permissions.js";
import { SubmissionConfigs } from "../submissions/SubmissionConfigs.js";
import type { AnnouncementDraft } from "../submissions/SubmissionState.js";

/** Opens the publish modal pre-filled with the announcement drafted for this submission (aiAnnouncements). */
export class AnnouncementOpenButton implements Button<void> {
    readonly customId = bare("an-open");

    getID(): string {
        return this.customId.id;
    }

    getBuilder(): ButtonBuilder {
        return new ButtonBuilder().setCustomId(this.customId.write()).setLabel("Review and publish").setStyle(ButtonStyle.Success);
    }

    async execute(guildHolder: GuildHolder, interaction: ButtonInteraction): Promise<void> {
        const submission = await withSubmission(guildHolder, interaction, canPublishSubmission);
        if (!submission) return;
        if (!submission.isPublishable()) {
            await answerEphemeral(interaction, "Submission is not publishable yet!");
            return;
        }
        const draft = submission.getConfigManager().getConfig(SubmissionConfigs.ANNOUNCEMENT);
        await interaction.showModal(new PublishAddSummaryModal().getBuilder(draft ?? undefined));
    }
}

export function announcementOpenRow(): ActionRowBuilder<ButtonBuilder> {
    return new ActionRowBuilder<ButtonBuilder>().addComponents(new AnnouncementOpenButton().getBuilder());
}

export async function openDraftedAnnouncement(interaction: ButtonInteraction, draft: AnnouncementDraft): Promise<void> {
    await interaction.showModal(new PublishAddSummaryModal().getBuilder(draft));
}
