import { ActionRowBuilder, ButtonBuilder, ButtonStyle, type ButtonInteraction } from "discord.js";
import { bare } from "../components/CustomIds.js";
import { PublishAddSummaryModal } from "../components/modals/PublishAddSummaryModal.js";
import type { GuildHolder } from "../GuildHolder.js";
import type { Button } from "../interface/Button.js";
import { answerEphemeral } from "../interaction/Reply.js";
import { withSubmission } from "../interaction/SubmissionGuard.js";
import { canPublishSubmission } from "../permissions/Permissions.js";
import { isFeatureOn } from "../features/Features.js";
import { freshDraft } from "./AnnouncementDraft.js";
import { hasTesting } from "./PublishSession.js";
import { reviewPublication } from "./PublicationReview.js";
import type { AnnouncementDraft } from "../submissions/SubmissionState.js";

/** Opens the publish modal pre-filled with the announcement drafted for this submission (aiAnnouncements). */
export class AnnouncementOpenButton implements Button<void> {
    readonly queuesTarget = true;
    readonly customId = bare("an-open");

    getID(): string {
        return this.customId.id;
    }

    getBuilder(): ButtonBuilder {
        return new ButtonBuilder().setCustomId(this.customId.write()).setLabel("Review and publish").setStyle(ButtonStyle.Success);
    }

    async execute(guildHolder: GuildHolder, interaction: ButtonInteraction): Promise<void> {
        if (!isFeatureOn(guildHolder, "aiAnnouncements")) return answerEphemeral(interaction, "Open Publish again to use the current archive settings.");
        const submission = await withSubmission(guildHolder, interaction, canPublishSubmission);
        if (!submission) return;
        if (!submission.isPublishable()) {
            await answerEphemeral(interaction, "Submission is not publishable yet!");
            return;
        }
        if (interaction.inCachedGuild() && hasTesting(submission)) return reviewPublication(submission, interaction, interaction.member);
        // Opening the modal has the same Discord deadline as the initial button. Never pre-fill a stale draft.
        const draft = await Promise.race([
            freshDraft(submission).catch(() => null),
            new Promise<null>(resolve => setTimeout(() => resolve(null), 1000).unref()),
        ]);
        await interaction.showModal(new PublishAddSummaryModal().getBuilder(draft ?? undefined, submission.getRevisionsManager().getCurrentRevision()?.id));
    }
}

export function announcementOpenRow(): ActionRowBuilder<ButtonBuilder> {
    return new ActionRowBuilder<ButtonBuilder>().addComponents(new AnnouncementOpenButton().getBuilder());
}

export async function openDraftedAnnouncement(interaction: ButtonInteraction, draft: AnnouncementDraft): Promise<void> {
    await interaction.showModal(new PublishAddSummaryModal().getBuilder(draft));
}
