import { editableText, MAX_THREAD_NAME } from "../../ui/DiscordLimits.js";
import { LabelBuilder, MessageFlags, ModalBuilder, ModalSubmitInteraction, TextInputBuilder, TextInputStyle } from "discord.js";
import { GuildHolder } from "../../GuildHolder.js";
import { Modal } from "../../interface/Modal.js";
import { canEditSubmission, escapeDiscordString } from "../../utils/Util.js";
import { withSubmission } from "../../interaction/SubmissionGuard.js";
import { privateReceipt, postActivity } from "../../notify/ChangeReplies.js";
import { answerEphemeral } from "../../interaction/Reply.js";
import { CustomIds } from "../CustomIds.js";

/** Discord's limit on a thread's name. */
export const NAME_MAX = MAX_THREAD_NAME;

/**
 * The new name for a submission. The bot renames the thread; its thread-update handler then records the name and
 * redraws the panel and the drafts, as when the owner renames the thread in Discord.
 */
export class RenameModal implements Modal {
    readonly customId = CustomIds.renameModal;

    getID(): string {
        return this.customId.id;
    }

    getBuilder(current: string): ModalBuilder {
        const input = new TextInputBuilder()
            .setCustomId("nameInput")
            .setStyle(TextInputStyle.Short)
            .setMinLength(1)
            .setMaxLength(NAME_MAX)
            .setRequired(true);
        if (current) input.setValue(editableText(current,"The thread name",NAME_MAX));
        return new ModalBuilder()
            .setCustomId(this.customId.write())
            .setTitle("Rename submission")
            .addLabelComponents(new LabelBuilder().setLabel("Name").setDescription("The name of the post in the archive").setTextInputComponent(input));
    }

    async execute(guildHolder: GuildHolder, interaction: ModalSubmitInteraction): Promise<void> {
        const submission = await withSubmission(guildHolder, interaction, canEditSubmission);
        if (!submission) return;
        const name = interaction.fields.getTextInputValue("nameInput").replace(/\s+/g, " ").trim();
        if (!name || name.length > NAME_MAX) {
            await answerEphemeral(interaction, "Use 1–100 characters for the thread name.");
            return;
        }
        const thread = await submission.getSubmissionChannel(true).catch(() => null);
        if (!thread) {
            await answerEphemeral(interaction, "The submission's thread could not be found.");
            return;
        }
        if (thread.name === name) {
            await answerEphemeral(interaction, "That is already its name.");
            return;
        }
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        const old = thread.name;
        let renamed;
        try {
            renamed = await thread.setName(name, `Renamed by ${interaction.user.username}`);
        } catch (error) {
            console.error("Failed to rename a submission thread:", error);
            await interaction.editReply({ content: "The thread could not be renamed. The bot may be missing the Manage Threads permission." });
            return;
        }
        await submission.recordRename(old, renamed.name, interaction.user.id);
        await interaction.editReply({ content: `Renamed to **${escapeDiscordString(renamed.name)}**.` });
        // Older archives have no panel receipt.
        if (!privateReceipt(guildHolder) && thread.isSendable()) {
            await postActivity(guildHolder, interaction, thread, {
                content: `<@${interaction.user.id}> renamed the submission from **${escapeDiscordString(old)}** to **${escapeDiscordString(name)}**`,
                flags: [MessageFlags.SuppressNotifications],
                allowedMentions: { parse: [] },
            }).catch(error => console.error("Failed to post the rename:", error));
        }
    }
}
