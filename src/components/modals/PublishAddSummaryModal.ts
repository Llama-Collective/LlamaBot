import { editableText } from "../../ui/DiscordLimits.js";
import { BODY_MAX, TITLE_MAX } from "../../announce/AnnouncementDraft.js";
import { publishFromInteraction } from "../../interaction/PublishSubmission.js";
import { LabelBuilder, ModalBuilder, ModalSubmitInteraction, StringSelectMenuBuilder, StringSelectMenuOptionBuilder, TextInputBuilder, TextInputStyle } from "discord.js";
import type { AnnouncementDraft } from "../../submissions/SubmissionState.js";
import { isFeatureOn } from "../../features/Features.js";
import { GuildHolder } from "../../GuildHolder.js";
import { Modal } from "../../interface/Modal.js";
import { canPublishSubmission, replyEphemeral } from "../../utils/Util.js";
import { PublishCommitMessage } from "../../submissions/Publish.js";
import { withSubmission } from "../../interaction/SubmissionGuard.js";
import { CustomIds } from "../CustomIds.js";

export class PublishAddSummaryModal implements Modal<string | void> {
    readonly customId = CustomIds.publishAddSummaryModal;

    getID(): string {
        return this.customId.id;
    }

    /**
     * The modal; with a draft (aiAnnouncements, plan §11.8) its fields are pre-filled with the AI's announcement for the
     * person to read and change, and a choice says whether it goes to the updates channel or only to the git history
     * (decision 82: trivial changes go to git only, unless the person publishing says otherwise).
     */
    getBuilder(draft?: AnnouncementDraft, editId?: string): ModalBuilder {

        return this.summaryForm(this.customId.write(draft?.basis ?? (editId ? `edit-${editId}` : undefined)), draft);
    }

    summaryForm(id: string, draft?: Pick<AnnouncementDraft, "title" | "body" | "size">): ModalBuilder {
        const modal = new ModalBuilder().setCustomId(id).setTitle('Changelog Summary');

        const titleInput = new TextInputBuilder()
            .setCustomId('titleInput')
            .setPlaceholder('One-line summary of changes made')
            .setMaxLength(TITLE_MAX)
            .setStyle(TextInputStyle.Short)
            .setRequired(false);
        if (draft?.title) titleInput.setValue(editableText(draft.title,"The summary",TITLE_MAX));

        const titleLabel = new LabelBuilder()
            .setLabel('Summary title')
            .setTextInputComponent(titleInput);

        const descriptionInput = new TextInputBuilder()
            .setCustomId('detailInput')
            .setPlaceholder('Optional detailed description of changes made')
            .setMaxLength(BODY_MAX)
            .setStyle(TextInputStyle.Paragraph)
            .setRequired(false);
        if (draft?.body) descriptionInput.setValue(editableText(draft.body,"The changelog",BODY_MAX));

        const descriptionLabel = new LabelBuilder()
            .setLabel('What changed (optional)')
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
                    new StringSelectMenuOptionBuilder().setLabel('Git history only').setValue('git').setDefault(trivial),
                );
            modal.addLabelComponents(new LabelBuilder().setLabel('Where it goes').setStringSelectMenuComponent(where));
        }

        return modal
    }

    async execute(guildHolder: GuildHolder, interaction: ModalSubmitInteraction, basis?: string | void): Promise<void> {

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
        await publishFromInteraction(submission, interaction, { silent, details: publishMessage, ...(basis ? { basis } : {}) });
    }
}
