import { ButtonBuilder, ButtonInteraction, ButtonStyle } from "discord.js";
import { GuildHolder } from "../../GuildHolder.js";
import { Button } from "../../interface/Button.js";
import { canPublishSubmission, replyEphemeral } from "../../utils/Util.js";
import { SubmissionConfigs } from "../../submissions/SubmissionConfigs.js";
import { PublishAddSummaryModal } from "../modals/PublishAddSummaryModal.js";
import { withSubmission } from "../../interaction/SubmissionGuard.js";
import { CustomIds } from "../CustomIds.js";
import { isFeatureOn } from "../../features/Features.js";
import { announcementOpenRow, openDraftedAnnouncement } from "../../announce/AnnouncementButton.js";
import { draftAnnouncement, freshDraft } from "../../announce/AnnouncementDraft.js";
import { MessageFlags } from "discord.js";

export class PublishButton implements Button {
    readonly customId = CustomIds.publishButton;

    getID(): string {
        return this.customId.id;
    }

    getBuilder(is_published: boolean): ButtonBuilder {
        return new ButtonBuilder()
            .setCustomId(this.customId.write())
            .setLabel(is_published ? 'Republish!' : 'Publish!')
            .setStyle(ButtonStyle.Success);
    }

    async execute(guildHolder: GuildHolder, interaction: ButtonInteraction): Promise<void> {
        const submission = await withSubmission(guildHolder, interaction, canPublishSubmission);
        if (!submission) return;

        if (!submission.isPublishable()) {
            replyEphemeral(interaction, 'Submission is not publishable yet!');
            return;
        }

        // AI-drafted announcements (plan §11.8): every publish, new or not, goes through the modal pre-filled with the
        // draft, so the person publishing reads it first. A fresh draft opens at once; otherwise it is drafted now.
        if (isFeatureOn(guildHolder, "aiAnnouncements")) {
            // A modal must open within Discord's three seconds; working out whether the stored draft is still fresh
            // reads the archived entry, so past a second and a half the slower path below is taken.
            const draft = await Promise.race([
                freshDraft(submission).catch(() => null),
                new Promise<null>(resolve => setTimeout(() => resolve(null), 1500)),
            ]);
            if (draft) {
                await openDraftedAnnouncement(interaction, draft);
                return;
            }
            await interaction.deferReply({ flags: MessageFlags.Ephemeral });
            await draftAnnouncement(submission).catch(error => console.error("Failed to draft the announcement:", error));
            await interaction.editReply({ content: "The announcement is drafted. Read it, change it if you like, and publish.", components: [announcementOpenRow()] });
            return;
        }

        const existing = await guildHolder.getRepositoryManager().findEntryBySubmissionId(submission.getId());
        if (existing) {
            await interaction.showModal(new PublishAddSummaryModal().getBuilder())
            return;
        }
        
        const msg = await interaction.reply({
            content: `<@${interaction.user.id}> initiated publishing!`,
        });

        try {
            await submission.publish(false, false, false, undefined, async (status: string) => {
                await msg.edit({ content: `<@${interaction.user.id}> initiated publishing!\nStatus: ${status}` });
            });
        } catch(e: any) {
            console.error(e);
            await interaction.followUp({
                content: `Failed to publish submission because of error: ${e.message}`,
            });
            return;
        }

        await msg.delete().catch(() => { });

        const url = submission.getConfigManager().getConfig(SubmissionConfigs.POST)?.threadURL;
        const isLocked = submission.getConfigManager().getConfig(SubmissionConfigs.IS_LOCKED);
        await interaction.followUp({
            content: `<@!${interaction.user.id}> published the submission! ${url}` + (isLocked ? `\nNote: The submission has been locked to prevent republishing. Please contact an editor/endorser if it needs to be republished.` : ''),
        });
    }

}
