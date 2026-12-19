import { prepareReviewEdit } from "../review/ReviewChange.js";
import { editableText } from "../ui/DiscordLimits.js";
import { clip } from "../ui/Design.js";
import {
    ButtonBuilder, ButtonStyle, LabelBuilder, MessageFlags, ModalBuilder, TextInputBuilder, TextInputStyle,
    type ButtonInteraction, type ChatInputCommandInteraction, type ModalSubmitInteraction,
} from "discord.js";
import { bare, one } from "../components/CustomIds.js";
import { isFeatureOn } from "../features/Features.js";
import type { GuildHolder } from "../GuildHolder.js";
import { answerEphemeral } from "../interaction/Reply.js";
import { withSubmission } from "../interaction/SubmissionGuard.js";
import type { Button } from "../interface/Button.js";
import type { Modal } from "../interface/Modal.js";
import { isAuthor } from "../permissions/Permissions.js";
import { registerPanelSection } from "../submissions/PanelSections.js";
import type { Submission } from "../submissions/Submission.js";
import { SubmissionConfigs } from "../submissions/SubmissionConfigs.js";
import { ALT_LIMIT, confirmAltText, imageFields, imageVersion } from "./AltText.js";

const OPEN = bare("health-alt");
const SAVE = one("health-alt-save");

async function authorSubmission(holder: GuildHolder, interaction: ButtonInteraction | ChatInputCommandInteraction | ModalSubmitInteraction) {
    if (!isFeatureOn(holder, "archiveHealth")) {
        await answerEphemeral(interaction, "Archive health is turned off.");
        return null;
    }
    const submission = await withSubmission(holder, interaction, isAuthor, {
        notFound: "Use this in a submission thread.", denied: "Only the submission's authors can confirm image descriptions.",
    });
    if (!submission) return null;
    if (submission.imagesProcessing || !submission.getConfigManager().getConfig(SubmissionConfigs.IMAGES)?.length) {
        await answerEphemeral(interaction, "Choose images and finish processing them first.");
        return null;
    }
    return submission;
}

export class AltTextButton implements Button<void> {
    readonly customId = OPEN;
    getID() { return OPEN.id; }

    getBuilder() {
        return new ButtonBuilder().setCustomId(OPEN.write()).setLabel("Alt text").setStyle(ButtonStyle.Secondary);
    }

    async execute(holder: GuildHolder, interaction: ButtonInteraction | ChatInputCommandInteraction) {
        const submission = await authorSubmission(holder, interaction);
        if (submission) await interaction.showModal(new AltTextModal().getBuilder(submission));
    }
}

export class AltTextModal implements Modal<string> {
    readonly customId = SAVE;
    getID() { return SAVE.id; }

    getBuilder(submission: Submission) {
        const images = submission.getConfigManager().getConfig(SubmissionConfigs.IMAGES) ?? [];
        const modal = new ModalBuilder().setCustomId(SAVE.write(imageVersion(images))).setTitle("Review image alt text");
        for (const [i, { image, suggested, text }] of imageFields(submission).entries()) {
            const field = new TextInputBuilder().setStyle(TextInputStyle.Paragraph).setCustomId(`image-${i}`)
                .setRequired(false).setMaxLength(ALT_LIMIT).setPlaceholder("Describe what someone can see in this image.");
            if (text) field.setValue(editableText(text, "The image description", ALT_LIMIT));
            modal.addLabelComponents(new LabelBuilder().setLabel(clip(`${i + 1}. ${image.name}`, 45))
                .setDescription(suggested ? "AI draft. Edit to confirm, or clear to discard." : "Leave blank to omit alt text.")
                .setTextInputComponent(field));
        }
        return modal;
    }

    async execute(holder: GuildHolder, interaction: ModalSubmitInteraction, version: string) {
        const submission = await authorSubmission(holder, interaction);
        if (!submission) return;
        const images = submission.getConfigManager().getConfig(SubmissionConfigs.IMAGES) ?? [];
        const save = prepareReviewEdit(submission, interaction.user.id, "Images");
        if (imageVersion(images) !== version || !confirmAltText(submission, version, imageFields(submission).map((_, i) => interaction.fields.getTextInputValue(`image-${i}`)))) {
            await answerEphemeral(interaction, "The images or their descriptions changed. Open Alt text again to review them.");
            return;
        }
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        await save();
        await interaction.editReply("Saved the image descriptions for the next publish.");
        await submission.statusUpdated();
    }
}

registerPanelSection({
    id: "archive-alt", order: 65,
    async render(submission) {
        if (!isFeatureOn(submission.getGuildHolder(), "archiveHealth")) return null;
        const fields = imageFields(submission);
        if (!fields.length) return null;
        const drafts = fields.filter(field => field.suggested).length;
        return {
            lines: drafts ? [`Alt text for ${drafts} image${drafts === 1 ? "" : "s"} ready for the author to review`] : [],
            buttons: [new AltTextButton().getBuilder()],
        };
    },
});
