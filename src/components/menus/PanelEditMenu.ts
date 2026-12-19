import { optionText } from "./PickerPages.js";
import { ActionRowBuilder, AnySelectMenuInteraction, StringSelectMenuBuilder, StringSelectMenuOptionBuilder, type Interaction, type MessageActionRowComponentBuilder } from "discord.js";
import type { GuildHolder } from "../../GuildHolder.js";
import type { Menu } from "../../interface/Menu.js";
import { showAiEditModal } from "../../agent/AiEdit.js";
import { showPending } from "../../agent/PendingView.js";
import { pendingFor } from "../../agent/PendingStore.js";
import { showCandidates } from "../../candidates/CandidatesView.js";
import { isFeatureOn } from "../../features/Features.js";
import { answerEphemeral } from "../../interaction/Reply.js";
import { canEditSubmission } from "../../permissions/Permissions.js";
import type { Submission } from "../../submissions/Submission.js";
import { SubmissionConfigs } from "../../submissions/SubmissionConfigs.js";
import { recordLook } from "../../submissions/sections/LastLooked.js";
import { PanelIds } from "../../submissions/sections/PanelIds.js";
import { panelSubmission } from "../../submissions/sections/PanelViews.js";
import { EditRevisionModal } from "../modals/EditRevisionModal.js";
import { SetArchiveCategoryMenu } from "./SetArchiveCategoryMenu.js";
import { SetAttachmentsMenu } from "./SetAttachmentsMenu.js";
import { SetAuthorsMenu } from "./SetAuthorsMenu.js";
import { SetImagesMenu } from "./SetImagesMenu.js";
import { SetTagsMenu } from "./SetTagsMenu.js";

export type EditChoice = "text" | "ai" | "authors" | "channel" | "tags" | "images" | "attachments" | "files" | "pending";

type EditOption = { value: EditChoice; label: string; description: string };

/**
 * Edit post ▾ (plan §11.3 B, flag `panel`): one private menu with only what this person may change, each item
 * running the same flow and checks as the button or command it stands for. A step comes after the steps it needs, as
 * on the panel (tags need the channel, attachments the images).
 */
export class PanelEditMenu implements Menu {
    readonly customId = PanelIds.editMenu;

    getID(): string {
        return this.customId.id;
    }

    /** What this person may use now; empty when nothing. */
    static options(guildHolder: GuildHolder, interaction: Interaction, submission: Submission): EditOption[] {
        const config = submission.getConfigManager();
        const options: EditOption[] = [];
        if (canEditSubmission(interaction, submission)) {
            const hasDraft = submission.getRevisionsManager().getCurrentRevision() !== null;
            const authors = config.getConfig(SubmissionConfigs.AUTHORS);
            const channel = config.getConfig(SubmissionConfigs.ARCHIVE_CHANNEL_ID);
            const tags = config.getConfig(SubmissionConfigs.TAGS);
            const images = config.getConfig(SubmissionConfigs.IMAGES);
            if (hasDraft) options.push({ value: "text", label: "Edit text", description: "Edit the post's Markdown" });
            if (hasDraft && isFeatureOn(guildHolder, "submissionAgent")) options.push({ value: "ai", label: "Ask AI to edit", description: "Say what to change; you see the diff before it is saved" });
            options.push({ value: "authors", label: "Authors", description: "Who made it and who is acknowledged" });
            if (authors !== null) options.push({ value: "channel", label: "Channel", description: "Where it is archived" });
            if (channel) options.push({ value: "tags", label: "Tags", description: "The archive channel's tags" });
            if (tags !== null) options.push({ value: "images", label: "Images", description: "The post's images" });
            if (images !== null) options.push({ value: "attachments", label: "Attachments", description: "Schematics, Crea sessions, worlds and other files" });
            if (isFeatureOn(guildHolder, "fileCandidates")) options.push({ value: "files", label: "Posted files", description: "Files posted in the thread, to use in the post" });
        }
        if (isFeatureOn(guildHolder, "submissionAgent")) {
            const waiting = pendingFor(submission, interaction.user.id, false).length;
            if (waiting > 0) options.push({ value: "pending", label: `Pending changes (${waiting})`, description: "Changes waiting for you to confirm" });
        }
        return options;
    }

    /** The menu with the options, or null when the person may use none of them. */
    static row(guildHolder: GuildHolder, interaction: Interaction, submission: Submission): ActionRowBuilder<MessageActionRowComponentBuilder> | null {
        const options = PanelEditMenu.options(guildHolder, interaction, submission);
        if (options.length === 0) return null;
        const menu = new StringSelectMenuBuilder()
            .setCustomId(PanelIds.editMenu.write())
            .setPlaceholder("What do you want to change?")
            .setMinValues(1)
            .setMaxValues(1)
            .addOptions(options.map(option => new StringSelectMenuOptionBuilder().setLabel(option.label).setValue(option.value).setDescription(optionText(option.description))));
        return new ActionRowBuilder<MessageActionRowComponentBuilder>().addComponents(menu);
    }

    getBuilder(): StringSelectMenuBuilder {
        return new StringSelectMenuBuilder().setCustomId(this.customId.write()).setPlaceholder("What do you want to change?");
    }

    async execute(guildHolder: GuildHolder, interaction: AnySelectMenuInteraction): Promise<void> {
        const submission = await panelSubmission(guildHolder, interaction);
        if (!submission) return;
        recordLook(submission, interaction.user.id);
        const choice = interaction.values[0] as EditChoice;
        // Checked again: the menu may be older than a change of roles or settings.
        if (!PanelEditMenu.options(guildHolder, interaction, submission).some(option => option.value === choice)) {
            await answerEphemeral(interaction, "You cannot use that here now.");
            return;
        }

        // These open a modal, which must be the interaction's first answer.
        if (choice === "text") {
            const current = submission.getRevisionsManager().getCurrentRevision();
            const revision = current ? await submission.getRevisionsManager().getRevisionById(current.id) : null;
            if (!revision) {
                await answerEphemeral(interaction, "The current draft is unavailable.");
                return;
            }
            await interaction.showModal(new EditRevisionModal().getBuilder(guildHolder, revision));
            return;
        }
        if (choice === "ai") {
            await showAiEditModal(interaction, submission);
            return;
        }

        // The rest answer with a new private message. The menu is reset first, so the same item can be picked again.
        const row = PanelEditMenu.row(guildHolder, interaction, submission);
        await interaction.update({ components: row ? [row] : [] });
        switch (choice) {
            case "authors":
                // As the panel's Let's Start / Change Authors button: the first press also starts the AI's extraction.
                if (submission.getConfigManager().getConfig(SubmissionConfigs.AUTHORS) === null) submission.checkLLMExtraction();
                await SetAuthorsMenu.sendAuthorsMenuAndButton(submission, interaction, false);
                return;
            case "channel":
                await SetArchiveCategoryMenu.sendArchiveCategorySelector(submission, interaction);
                return;
            case "tags":
                await SetTagsMenu.sendTagsMenu(submission, interaction);
                return;
            case "images":
                await SetImagesMenu.sendImagesMenuAndButton(submission, interaction);
                return;
            case "attachments":
                await SetAttachmentsMenu.sendAttachmentsMenuAndButton(submission, interaction);
                return;
            case "files":
                await showCandidates(interaction, submission);
                return;
            case "pending":
                await showPending(interaction, submission);
                return;
        }
    }
}
