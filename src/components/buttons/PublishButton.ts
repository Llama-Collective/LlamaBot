import { ButtonBuilder, ButtonInteraction, ButtonStyle, MessageFlags } from "discord.js";
import { GuildHolder } from "../../GuildHolder.js";
import { Button } from "../../interface/Button.js";
import { canPublishSubmission, replyEphemeral } from "../../utils/Util.js";
import { publishFromInteraction } from "../../interaction/PublishSubmission.js";
import { PublishAddSummaryModal } from "../modals/PublishAddSummaryModal.js";
import { withSubmission } from "../../interaction/SubmissionGuard.js";
import { CustomIds } from "../CustomIds.js";
import { isFeatureOn } from "../../features/Features.js";
import { announcementOpenRow, openDraftedAnnouncement } from "../../announce/AnnouncementButton.js";
import { draftAnnouncement, freshDraft } from "../../announce/AnnouncementDraft.js";
import { hasTesting } from "../../announce/PublishSession.js";
import { reviewPublication } from "../../announce/PublicationReview.js";

export class PublishButton implements Button {
    // The model runs outside the queue. Saving its result and publishing manually each enter the queue once.
    readonly queuesTarget = true;
    readonly customId = CustomIds.publishButton;

    getID(): string {
        return this.customId.id;
    }

    getBuilder(is_published: boolean): ButtonBuilder {
        return new ButtonBuilder()
            .setCustomId(this.customId.write())
            .setLabel(is_published ? 'Republish' : 'Publish')
            .setStyle(ButtonStyle.Success);
    }

    async execute(guildHolder: GuildHolder, interaction: ButtonInteraction): Promise<void> {
        const submission = await withSubmission(guildHolder, interaction, canPublishSubmission);
        if (!submission) return;

        if (!submission.isPublishable()) {
            replyEphemeral(interaction, 'Submission is not publishable yet!');
            return;
        }

        if (interaction.inCachedGuild() && hasTesting(submission)) {
            return reviewPublication(submission, interaction, interaction.member);
        }
        // For a post without a session, keep the fast pre-filled announcement form.
        if (isFeatureOn(guildHolder, "aiAnnouncements")) {
            // A modal must open within Discord's three seconds; working out whether the stored draft is still fresh
            // reads the archived entry, so past a second and a half the slower path below is taken.
            const draft = await Promise.race([
                freshDraft(submission).catch(() => null),
                new Promise<null>(resolve => setTimeout(() => resolve(null), 1500).unref()),
            ]);
            if (draft) {
                await openDraftedAnnouncement(interaction, draft);
                return;
            }
            await interaction.deferReply({ flags: MessageFlags.Ephemeral });
            const prepared = await draftAnnouncement(submission).catch(error => console.error("Failed to draft the announcement:", error));
            const content = prepared ? "Review the announcement, make any changes, then publish." : "No current draft is available. You can enter the announcement manually.";
            await interaction.editReply({ content, components: [announcementOpenRow()] });
            return;
        }

        await submission.run(async () => {
            if (!canPublishSubmission(interaction, submission) || !submission.isPublishable()) {
                await replyEphemeral(interaction, "This submission is no longer ready to publish.");
                return;
            }
            const existing = await guildHolder.getRepositoryManager().findEntryBySubmissionId(submission.getId());
            if (existing) {
                await interaction.showModal(new PublishAddSummaryModal().getBuilder(undefined, submission.getRevisionsManager().getCurrentRevision()?.id));
                return;
            }
            await publishFromInteraction(submission, interaction);
        }, 1500);
    }
}
