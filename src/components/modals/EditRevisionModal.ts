import { ActionRowBuilder, LabelBuilder, ModalBuilder, ModalSubmitInteraction, Snowflake, TextInputBuilder, TextInputStyle } from "discord.js";
import { GuildHolder } from "../../GuildHolder.js";
import { Modal } from "../../interface/Modal.js";
import { Revision, RevisionType } from "../../submissions/Revision.js";
import { canEditSubmission, replyEphemeral, splitIntoChunks } from "../../utils/Util.js";
import { RevisionEmbed } from "../../embed/RevisionEmbed.js";
import { markdownMatchSchema, schemaToMarkdownTemplate } from "../../utils/MarkdownUtils.js";
import { FixErrorsButton } from "../buttons/FixErrorsButton.js";
import { tagReferencesInSubmissionRecords } from "../../utils/ReferenceUtils.js";
import { withSubmission } from "../../interaction/SubmissionGuard.js";
import { CustomIds } from "../CustomIds.js";

export class EditRevisionModal implements Modal {
    readonly customId = CustomIds.editRevisionModal;

    getID(): string {
        return this.customId.id;
    }

    getBuilder(guildHolder: GuildHolder, revision: Revision, storedID?: Snowflake): ModalBuilder {
        const modal = new ModalBuilder()
            .setCustomId(this.customId.write(revision.id))
            .setTitle('Edit Submission')

        const descriptionInput = new TextInputBuilder()
            .setCustomId('input1')
            .setStyle(TextInputStyle.Paragraph)
            .setPlaceholder('Formatted text for the submission.')
            .setRequired(true)

        const descriptionLabel = new LabelBuilder()
            .setLabel('Markdown Text:')
            .setTextInputComponent(descriptionInput);

        const descriptionInput2 = new TextInputBuilder()
            .setCustomId('input2')
            .setStyle(TextInputStyle.Paragraph)
            .setPlaceholder('If the text is too long, you can continue it here.')
            .setRequired(false)

        const descriptionLabel2 = new LabelBuilder()
            .setLabel('Markdown Text Continued:')
            .setTextInputComponent(descriptionInput2);

        let preset = '';
        if (storedID) {
            const tempData = guildHolder.getBot().getTempDataStore().getEntry(storedID);
            if (tempData) {
               preset = tempData.data;
            }
        }

        if (preset.length === 0) {
            preset = schemaToMarkdownTemplate(guildHolder.getSchema(), guildHolder.getSchemaStyles(), revision.records, revision.styles, true);
        }

        const split = splitIntoChunks(preset, 4000);
        if (split.length > 1) {
            descriptionInput.setValue(split[0]);
            descriptionInput2.setValue(split[1]);
        } else {
            descriptionInput.setValue(preset);
        }

        modal.addLabelComponents(descriptionLabel, descriptionLabel2);
        return modal
    }

    async execute(guildHolder: GuildHolder, interaction: ModalSubmitInteraction, revisionId: Snowflake): Promise<void> {
        const submission = await withSubmission(guildHolder, interaction, canEditSubmission);
        if (!submission) return;

        const revision = await submission.getRevisionsManager().getRevisionById(revisionId)
        if (!revision) {
            replyEphemeral(interaction, 'Revision not found')
            return
        }

        const input1 = interaction.fields.getTextInputValue('input1');
        const input2 = interaction.fields.getTextInputValue('input2');
        const input = input1 + (input2 ? '\n' + input2 : ''); 

        let result;

        try {
            result = markdownMatchSchema(input, guildHolder.getSchema(), guildHolder.getSchemaStyles());
        } catch (error: any) {

            // store
            const tempid = guildHolder.getBot().getTempDataStore().getNewId();
            guildHolder.getBot().getTempDataStore().addEntry(tempid, input, 60 * 60 * 1000); // Store for 1 hour
            const fixErrorsButton = new FixErrorsButton().getBuilder(revision, tempid);
            const row = new ActionRowBuilder().addComponents(fixErrorsButton);
            replyEphemeral(interaction, `Invalid input: ${error.message}`, {
                components: [row]
            });
            return;
        }
     

        const newRevisionData: Revision = {
            id: "",
            messageIds: [],
            type: RevisionType.Manual,
            parentRevision: revision.id,
            timestamp: Date.now(),
            records: result.records,
            styles: result.styles,
            references: []
        }

        const isCurrent = true; // submission.getRevisionsManager().isRevisionCurrent(revision.id);
      
        await interaction.reply({
            content: `<@${interaction.user.id}> Manually edited the submission${isCurrent ? ' and set it as current' : ''}`
        })

        if (!interaction.channel?.isSendable()) {
            replyEphemeral(interaction, 'Cannot send messages in this channel');
            return;
        }

        newRevisionData.references = await tagReferencesInSubmissionRecords(newRevisionData.records, revision.references, guildHolder, submission.getId()).catch(e =>{
            console.error("Failed to tag references:", e)
            return [];
        })

        const messages = await RevisionEmbed.sendRevisionMessages(interaction.channel, submission, newRevisionData, isCurrent);
      
        newRevisionData.id = messages[messages.length - 1].id; // Use the last message ID as the revision ID
        newRevisionData.messageIds = messages.map(m => m.id);
        await submission.getRevisionsManager().createRevision(newRevisionData);
        if (isCurrent) {
            await submission.getRevisionsManager().setCurrentRevision(newRevisionData.id, false);
        }
        submission.statusUpdated();
    }
}