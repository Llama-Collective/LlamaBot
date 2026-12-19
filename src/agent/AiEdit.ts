import { card } from "../ui/Design.js";
import { sendEmbeds } from "../submissions/sections/PanelViews.js";
import {
    ActionRowBuilder, ButtonBuilder, ButtonStyle, LabelBuilder, MessageFlags, ModalBuilder, TextInputBuilder, TextInputStyle,
    type AnySelectMenuInteraction, type ButtonInteraction, type ModalSubmitInteraction, type Snowflake,
} from "discord.js";
import type { GuildHolder } from "../GuildHolder.js";
import { isFeatureOn } from "../features/Features.js";
import type { Button } from "../interface/Button.js";
import type { Modal } from "../interface/Modal.js";
import { answerEphemeral } from "../interaction/Reply.js";
import { withSubmission } from "../interaction/SubmissionGuard.js";
import { canEditSubmission } from "../permissions/Permissions.js";
import type { Submission } from "../submissions/Submission.js";
import { AgentIds, type AiEditDecisionArgs } from "./AgentIds.js";
import { applyEdit } from "./ApplyPending.js";
import { proposeEdit, sectionsDiff, type EditProposal } from "./EditJob.js";

/**
 * "Ask AI to edit" (§11.3 B, submissionAgent): a modal takes the instruction; the agent's edit comes back as an
 * ephemeral preview with the changed sections as a diff, and Accept or Discard. The post changes only on Accept, made
 * by the person who accepted, so a bad AI edit never reaches the thread. The proposal is kept for an hour.
 */

const INSTRUCTION_MAX = 1000;
const KEEP_MS = 60 * 60 * 1000;

/** A proposal in the bot's temp store, for the person who asked. */
type StoredEdit = { submissionId: Snowflake; userId: Snowflake; proposal: EditProposal };

function agentOff(holder: GuildHolder): boolean {
    return !isFeatureOn(holder, "submissionAgent");
}

/** Opens the instruction modal. Called from the panel's Edit post menu. */
export async function showAiEditModal(interaction: ButtonInteraction | AnySelectMenuInteraction, submission: Submission): Promise<void> {
    if (agentOff(submission.getGuildHolder())) {
        await answerEphemeral(interaction, "Asking the AI to edit is not turned on for this archive.");
        return;
    }
    if (!canEditSubmission(interaction, submission)) {
        await answerEphemeral(interaction, "You do not have permission to edit this submission.");
        return;
    }
    if (!submission.getRevisionsManager().getCurrentRevision()) {
        await answerEphemeral(interaction, "This submission has no draft to edit yet.");
        return;
    }
    await interaction.showModal(new AiEditModal().getBuilder());
}

export class AiEditModal implements Modal<void> {
    readonly customId = AgentIds.aiEditModal;

    getID(): string {
        return this.customId.id;
    }

    getBuilder(): ModalBuilder {
        const input = new TextInputBuilder()
            .setCustomId("instruction")
            .setStyle(TextInputStyle.Paragraph)
            .setPlaceholder("For example: mention that it needs 2 hoppers")
            .setMaxLength(INSTRUCTION_MAX)
            .setRequired(true);
        return new ModalBuilder()
            .setCustomId(this.customId.write())
            .setTitle("Ask AI to edit")
            .addLabelComponents(new LabelBuilder().setLabel("What should change?").setTextInputComponent(input));
    }

    async execute(guildHolder: GuildHolder, interaction: ModalSubmitInteraction): Promise<void> {
        const submission = await withSubmission(guildHolder, interaction, canEditSubmission);
        if (!submission) return;
        if (agentOff(guildHolder)) {
            await answerEphemeral(interaction, "Asking the AI to edit is not turned on for this archive.");
            return;
        }
        const instruction = interaction.fields.getTextInputValue("instruction").trim().slice(0, INSTRUCTION_MAX);
        if (!instruction) {
            await answerEphemeral(interaction, "Write what should change.");
            return;
        }
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        // The handler runs in the submission's work queue: the model call runs after it, and answers the deferred reply.
        preview(guildHolder, interaction, submission, instruction).catch(async error => {
            console.error("Ask AI to edit failed:", error);
            await interaction.editReply({ content: "The AI edit failed. Use Edit text instead." }).catch(() => null);
        });
    }
}

async function preview(guildHolder: GuildHolder, interaction: ModalSubmitInteraction, submission: Submission, instruction: string): Promise<void> {
    const proposal = await proposeEdit(submission, instruction, submission.getId());
    if (!proposal) {
        await interaction.editReply({ content: "The AI could not make that edit. Try other words, or use Edit text." });
        return;
    }
    const revisions = submission.getRevisionsManager();
    const base = proposal.baseRevisionId ? await revisions.getRevisionById(proposal.baseRevisionId) : null;
    if (!base) {
        await interaction.editReply({ content: "The draft changed while the AI was working. Ask again to edit the latest text." });
        return;
    }
    const store = guildHolder.getBot().getTempDataStore();
    const key = store.getNewId();
    const stored: StoredEdit = { submissionId: submission.getId(), userId: interaction.user.id, proposal };
    store.addEntry(key, stored, KEEP_MS);
    const changes = sectionsDiff(submission, base.records, proposal.records, proposal.styles, proposal.changed);
    if (!changes.length) {
        store.removeEntry(key);
        await interaction.editReply({ content:"There’s no visible change to the draft." });
        return;
    }
    const embeds = changes.map((body,i) =>
        card(i ? `Proposed changes · ${i+1} of ${changes.length}` : proposal.summary, "blue", body));
    embeds.at(-1)!.setFooter({ text:"AI suggestion · Accept to update the draft" });
    const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
        new AiEditDecisionButton().getBuilder({ accept: true, key }),
        new AiEditDecisionButton().getBuilder({ accept: false, key }),
    );
    await sendEmbeds(interaction,embeds,[row]);
}

/** Accept or Discard an AI edit's preview. */
export class AiEditDecisionButton implements Button<AiEditDecisionArgs> {
    readonly customId = AgentIds.aiEditDecision;

    getID(): string {
        return this.customId.id;
    }

    getBuilder(args: AiEditDecisionArgs): ButtonBuilder {
        return new ButtonBuilder()
            .setCustomId(this.customId.write(args))
            .setLabel(args.accept ? "Accept" : "Discard")
            .setStyle(args.accept ? ButtonStyle.Success : ButtonStyle.Secondary);
    }

    async execute(guildHolder: GuildHolder, interaction: ButtonInteraction, args: AiEditDecisionArgs): Promise<void> {
        const store = guildHolder.getBot().getTempDataStore();
        const entry = store.getEntry(args.key)?.data as StoredEdit | undefined;
        if (!args.accept) {
            store.removeEntry(args.key);
            await interaction.update({ content: "Discarded.", embeds: [], components: [] });
            return;
        }
        const submission = await withSubmission(guildHolder, interaction, canEditSubmission);
        if (!submission) return;
        if (agentOff(guildHolder)) {
            await answerEphemeral(interaction, "Asking the AI to edit is not turned on for this archive.");
            return;
        }
        if (!entry || entry.submissionId !== submission.getId()) {
            await interaction.update({ content: "This proposal has expired. Ask again.", embeds: [], components: [] });
            return;
        }
        await interaction.deferUpdate();
        const { proposal } = entry;
        const result = await applyEdit(submission, interaction.user.id, proposal.baseRevisionId, proposal.records, proposal.styles, "ai-edit", proposal.summary);
        if (result.ok) store.removeEntry(args.key);
        await interaction.editReply({ content: result.ok ? "Accepted. The post was edited." : result.message, embeds: result.ok ? [] : undefined, components: result.ok ? [] : undefined });
    }
}
