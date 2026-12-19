import { splitText } from "../../review/MessagePacking.js";
import { ActionRowBuilder, AttachmentBuilder, ButtonBuilder, LabelBuilder, MessageFlags, ModalBuilder, ModalSubmitInteraction, Snowflake, TextInputBuilder, TextInputStyle } from "discord.js";
import { DraftChanged } from "../../submissions/RevisionManager.js";
import { GuildHolder } from "../../GuildHolder.js";
import { Modal } from "../../interface/Modal.js";
import { Revision, RevisionType } from "../../submissions/Revision.js";
import { canEditSubmission, replyEphemeral } from "../../utils/Util.js";
import { saveDraft } from "../../submissions/RevisionPosting.js";
import { markdownMatchSchema, schemaToMarkdownTemplate } from "../../utils/MarkdownUtils.js";
import { FixErrorsButton } from "../buttons/FixErrorsButton.js";
import { tagReferencesInSubmissionRecords } from "../../utils/ReferenceUtils.js";
import { withSubmission } from "../../interaction/SubmissionGuard.js";
import { CustomIds } from "../CustomIds.js";

type Continuation = {
    kind: "draft-part"; revision: string; before: string; remaining: string; owner?: string;
};

export function draftInputs(text: string) {
    // Leave room for edits. A modal has up to five fields, each at most 4,000 characters.
    const chunks = splitText(text,3900);
    const shown = chunks.slice(0,5);
    if (!shown.length) shown.push("");
    if (shown.length === 1 || shown.length < 5 && shown.at(-1)!.length > 3000) shown.push("");
    return {shown, remaining:chunks.slice(5).join("")};
}

export class EditRevisionModal implements Modal {
    readonly customId = CustomIds.editRevisionModal;

    getID(): string {
        return this.customId.id;
    }

    getBuilder(guildHolder: GuildHolder, revision: Revision, storedID?: Snowflake): ModalBuilder {
        const store = guildHolder.getBot().getTempDataStore();
        const stored: Continuation | string | undefined = storedID ? store.getEntry(storedID)?.data : undefined;
        const resume = stored && typeof stored !== "string" && stored.kind === "draft-part" && stored.revision === revision.id ? stored : null;
        const preset = resume?.remaining ?? (typeof stored === "string" ? stored :
            schemaToMarkdownTemplate(guildHolder.getSchema(), guildHolder.getSchemaStyles(), revision.records, revision.styles, true));
        const {shown, remaining} = draftInputs(preset);
        let key = "";
        if (remaining || resume) {
            key = store.getNewId();
            const context: Continuation = {kind:"draft-part", revision:revision.id, before:resume?.before ?? "", remaining, owner:resume?.owner};
            store.addEntry(key, context, 60*60_000);
        }
        const modal = new ModalBuilder()
            .setCustomId(this.customId.write([revision.id,shown.length,key].join(":")))
            .setTitle(remaining ? "Edit draft · More follows" : resume ? "Edit draft · Last part" : "Edit draft");
        for (const [i, value] of shown.entries()) {
            const label = !value ? "Continue here if needed" : shown.length > 1 ? `Markdown · ${i+1} of ${shown.length}` : "Markdown";
            const field = new TextInputBuilder().setCustomId(`input${i+1}`).setStyle(TextInputStyle.Paragraph)
                .setMaxLength(4000).setRequired(i === 0 && shown.length === 2 && !shown[1]);
            if (value) field.setValue(value);
            modal.addLabelComponents(new LabelBuilder().setLabel(label).setTextInputComponent(field));
        }
        return modal
    }

    async execute(guildHolder: GuildHolder, interaction: ModalSubmitInteraction, action: Snowflake): Promise<void> {
        const submission = await withSubmission(guildHolder, interaction, canEditSubmission);
        if (!submission) return;

        const [revisionId, count, key] = action.split(":");
        // Legacy dialogs used two fields with an implicit newline between them.
        const parts = Array.from({length: /^[1-5]$/.test(count) ? Number(count) : 2},(_,i) =>
            interaction.fields.getTextInputValue(`input${i+1}`));
        const edited = count ? parts.join("") : parts.filter(Boolean).join("\n");
        const store = key ? guildHolder.getBot().getTempDataStore() : undefined;
        const context: Continuation | undefined = key ? store?.getEntry(key)?.data : undefined;
        if (key && (context?.kind !== "draft-part" || context.revision !== revisionId ||
            context.owner && context.owner !== interaction.user.id)) {
            await interaction.reply({content:"This editing session expired. Your latest input is attached. The draft is unchanged.",
                flags: MessageFlags.Ephemeral, files:[new AttachmentBuilder(Buffer.from(edited), { name:"unsaved-part.md" })]});
            return;
        }
        const input = (context?.before ?? "") + edited;
        const unsaved = () => new AttachmentBuilder(Buffer.from(input), { name: "unsaved-draft.md" });
        const revision = await submission.getRevisionsManager().getRevisionById(revisionId);
        if (!revision) {
            await interaction.reply({ content: new DraftChanged().message, flags: MessageFlags.Ephemeral, files: [unsaved()] });
            return;
        }

        if (context?.remaining && store) {
            const id = store.getNewId();
            store.addEntry(id, {...context,owner:interaction.user.id,before:input},60*60_000);
            const next = new FixErrorsButton().getBuilder(revision,id).setLabel("Continue editing");
            await interaction.reply({
                content: "Your edits are held for one hour. Finish the remaining text to save the draft.",
                flags: MessageFlags.Ephemeral, components:[new ActionRowBuilder<ButtonBuilder>().addComponents(next)],
            });
            return;
        }

        let result;

        try {
            result = markdownMatchSchema(input, guildHolder.getSchema(), guildHolder.getSchemaStyles());
        } catch (error: any) {

            // store
            const tempid = guildHolder.getBot().getTempDataStore().getNewId();
            guildHolder.getBot().getTempDataStore().addEntry(tempid, input, 60 * 60 * 1000); // Store for 1 hour
            const fixErrorsButton = new FixErrorsButton().getBuilder(revision, tempid);
            const row = new ActionRowBuilder().addComponents(fixErrorsButton);
            await replyEphemeral(interaction, `Invalid input: ${error.message}`, {
                components: [row]
            });
            return;
        }


        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        try {
            const references = await tagReferencesInSubmissionRecords(result.records, revision.references, guildHolder, submission.getId())
                .catch(() => revision.references);
            await saveDraft(submission, {
                type: RevisionType.Manual, parentRevision: revision.id, timestamp: Date.now(),
                records: result.records, styles: result.styles, references,
            }, { by: interaction.user.id, source: "manual" });
        } catch (error) {
            if (!(error instanceof DraftChanged)) console.error("Draft edit failed:", error);
            const content = error instanceof DraftChanged ? error.message : "Could not save the draft. Your unsaved text is attached.";
            await interaction.editReply({ content, files: [unsaved()] });
            return;
        }
        await interaction.editReply({ content: "Draft updated." });
        await submission.statusUpdated();
    }
}
