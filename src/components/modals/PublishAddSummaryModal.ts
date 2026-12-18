import { LabelBuilder, MessageFlags, ModalBuilder, ModalSubmitInteraction, StringSelectMenuBuilder, StringSelectMenuOptionBuilder, TextInputBuilder, TextInputStyle } from "discord.js";
import type { AnnouncementDraft } from "../../submissions/SubmissionState.js";
import { isFeatureOn } from "../../features/Features.js";
import { GuildHolder } from "../../GuildHolder.js";
import { Modal } from "../../interface/Modal.js";
import { canPublishSubmission, replyEphemeral, truncateStringWithEllipsis } from "../../utils/Util.js";
import { SubmissionConfigs } from "../../submissions/SubmissionConfigs.js";
import { PublishCommitMessage } from "../../submissions/Publish.js";
import { withSubmission } from "../../interaction/SubmissionGuard.js";
import { CustomIds } from "../CustomIds.js";

export class PublishAddSummaryModal implements Modal {
    readonly customId = CustomIds.publishAddSummaryModal;

    getID(): string {
        return this.customId.id;
    }

    /**
     * The modal; with a draft (aiAnnouncements, plan §11.8) its fields are pre-filled with the AI's announcement for the
     * person to read and change, and a choice says whether it goes to the updates channel or only to the git history
     * (decision 82: trivial changes go to git only, unless the person publishing says otherwise).
     */
    getBuilder(draft?: AnnouncementDraft): ModalBuilder {

        const modal = new ModalBuilder()
            .setCustomId(this.customId.write())
            .setTitle('Changelog Summary');

        const titleInput = new TextInputBuilder()
            .setCustomId('titleInput')
            .setPlaceholder('One-line summary of changes made')
            .setMaxLength(200)
            .setStyle(TextInputStyle.Short)
            .setRequired(false);
        if (draft?.title) titleInput.setValue(draft.title.slice(0, 200));

        const titleLabel = new LabelBuilder()
            .setLabel('Commit Message:')
            .setTextInputComponent(titleInput);

        const descriptionInput = new TextInputBuilder()
            .setCustomId('detailInput')
            .setPlaceholder('Optional detailed description of changes made')
            .setMaxLength(1000)
            .setStyle(TextInputStyle.Paragraph)
            .setRequired(false);
        if (draft?.body) descriptionInput.setValue(draft.body.slice(0, 1000));

        const descriptionLabel = new LabelBuilder()
            .setLabel('Detailed Changelog (optional):')
            .setTextInputComponent(descriptionInput);

        modal.addLabelComponents(
            titleLabel,
            descriptionLabel
        );

        if (draft) {
            const trivial = draft.size === "trivial";
            const where = new StringSelectMenuBuilder()
                .setCustomId('whereInput')
                .setMinValues(1)
                .setMaxValues(1)
                .addOptions(
                    new StringSelectMenuOptionBuilder().setLabel('Announce in the updates channel').setValue('announce').setDefault(!trivial),
                    new StringSelectMenuOptionBuilder().setLabel('Git history only (a trivial change)').setValue('git').setDefault(trivial),
                );
            modal.addLabelComponents(new LabelBuilder().setLabel('Where it goes').setStringSelectMenuComponent(where));
        }

        return modal
    }

    async execute(guildHolder: GuildHolder, interaction: ModalSubmitInteraction): Promise<void> {

        const submission = await withSubmission(guildHolder, interaction, canPublishSubmission);
        if (!submission) return;

        if (!submission.isPublishable()) {
            replyEphemeral(interaction, 'Submission is not publishable yet!');
            return;
        }

        const title = interaction.fields.getTextInputValue('titleInput').trim();
        const detail = interaction.fields.getTextInputValue('detailInput').trim();

        const publishMessage: PublishCommitMessage = {
            message: title.length > 0 ? title : undefined,
            detailedDescription: detail.length > 0 ? detail : undefined,
        };
        // Git history only: published without the updates-channel post (aiAnnouncements, decision 82).
        let silent = false;
        try {
            silent = isFeatureOn(guildHolder, "aiAnnouncements") && interaction.fields.getStringSelectValues('whereInput')[0] === 'git';
        } catch {
            silent = false; // the modal had no choice (no draft)
        }
        // A quiet archive keeps publishing's progress and result to the person publishing (§11.2 rule 3).
        const quiet = isFeatureOn(guildHolder, "quietBot");

        const msg = quiet ? null : await interaction.reply({
            content: `<@${interaction.user.id}> initiated publishing!`,
        });
        if (quiet) await interaction.reply({ content: 'Publishing…', flags: MessageFlags.Ephemeral });

        try {
            await submission.publish(silent, false, false, publishMessage, async (status: string) => {
                if (msg) await msg.edit({ content: `<@${interaction.user.id}> initiated publishing!\nStatus: ${status}` });
                else await interaction.editReply({ content: `Publishing…\nStatus: ${status}` });
            });
        } catch (e: any) {
            console.error(e);
            await interaction.followUp({
                content: `Failed to publish submission because of error: ${e.message}`,
                ...(quiet ? { flags: MessageFlags.Ephemeral } : {}),
            });
            return;
        }

        if (msg) await msg.delete().catch(() => { });

        const url = submission.getConfigManager().getConfig(SubmissionConfigs.POST)?.threadURL;
        const isLocked = submission.getConfigManager().getConfig(SubmissionConfigs.IS_LOCKED);


        // await interaction.followUp({
        //     content: `Submission published successfully! ${url}` + (isLocked ? `\nNote: The submission has been locked to prevent republishing. Please contact an editor/endorser if it needs to be republished.` : ''),
        // });

        const message = `<@${interaction.user.id}> published the submission! ${url}`;
        const lockNote = isLocked ? `\nNote: The submission has been locked to prevent republishing. Please contact an editor/endorser if it needs to be republished.` : '';

        const commitMessage = publishMessage.message ? `\nSummary: ${publishMessage.message}` : '';
        const detailedMessage = publishMessage.detailedDescription ? `\nDetails:\n${publishMessage.detailedDescription}` : '';
        
        await interaction.followUp({
            content: truncateStringWithEllipsis(message + lockNote + commitMessage + detailedMessage, 2000),
            ...(quiet ? { flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } } : {}),
        });

    }
}
