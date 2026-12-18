import { ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder, LabelBuilder, ModalBuilder, TextInputBuilder, TextInputStyle, type ButtonInteraction, type ModalSubmitInteraction } from "discord.js";
import { codec } from "../components/CustomIds.js";
import { GuildConfigs } from "../config/GuildConfigs.js";
import type { GuildHolder } from "../GuildHolder.js";
import type { Button } from "../interface/Button.js";
import type { Modal } from "../interface/Modal.js";
import { answerEphemeral } from "../interaction/Reply.js";
import { Notifier } from "../notify/Notifier.js";
import { isGuideMaintainer } from "./GuideAccess.js";
import { GuideBotState } from "./GuideState.js";
import { changeGuides, readGuides } from "./GuideStore.js";
import type { GuideItem } from "./GuideTypes.js";

/**
 * The weekly guide digest (decision 91): one message per proposed item in the guide digest channel, with Accept, Edit
 * and Reject (with a reason), one press each, the evidence one click away. A decision edits the message to say who
 * decided what; the items and the rendered guide are committed to the archive repository.
 */

const decide = codec<string>("gd-a", id => [id], args => args[0] ?? null);
const editId = codec<string>("gd-e", id => [id], args => args[0] ?? null);
const rejectId = codec<string>("gd-r", id => [id], args => args[0] ?? null);
const editModalId = codec<string>("gd-em", id => [id], args => args[0] ?? null);
const rejectModalId = codec<string>("gd-rm", id => [id], args => args[0] ?? null);

function itemEmbed(item: GuideItem, evidence: string, footer?: string): EmbedBuilder {
    const embed = new EmbedBuilder()
        .setTitle(`${item.kind} · ${item.strength} · ${item.scope.category}`.slice(0, 256))
        .setDescription(`${item.text}\n\n**Why:** ${item.rationale}${item.newEvidence ? `\n**New since it was rejected:** ${item.newEvidence}` : ""}\n\n**Evidence:**\n${evidence}`.slice(0, 4000))
        .setColor(item.status === "accepted" ? 0x22aa55 : item.status === "rejected" ? 0xaa3333 : 0x3388cc);
    if (footer) embed.setFooter({ text: footer.slice(0, 2048) });
    return embed;
}

function buttons(itemId: string): ActionRowBuilder<ButtonBuilder> {
    return new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder().setCustomId(decide.write(itemId)).setLabel("Accept").setStyle(ButtonStyle.Success),
        new ButtonBuilder().setCustomId(editId.write(itemId)).setLabel("Edit").setStyle(ButtonStyle.Secondary),
        new ButtonBuilder().setCustomId(rejectId.write(itemId)).setLabel("Reject").setStyle(ButtonStyle.Danger),
    );
}

/** The evidence of an item as lines linking to the submissions' threads. */
async function evidenceText(holder: GuildHolder, item: GuideItem): Promise<string> {
    const files = await readGuides(holder);
    const lines = item.evidence.map(id => {
        const observation = files.observations.find(candidate => candidate.id === id);
        if (!observation) return `- ${id}`;
        return `- ${observation.text} (<#${observation.submissionId}>)`;
    });
    return lines.join("\n") || "(none)";
}

/** Posts one message per new proposal in the guide digest channel; nothing when no channel is set. */
export async function postGuideDigest(holder: GuildHolder, proposed: readonly GuideItem[]): Promise<void> {
    if (proposed.length === 0) return;
    const channelId = holder.getConfigManager().getConfig(GuildConfigs.GUIDE_DIGEST_CHANNEL_ID);
    if (!channelId) return;
    const channel = await holder.getGuild().channels.fetch(channelId).catch(() => null);
    if (!channel || !channel.isSendable()) return;
    const state = holder.getBotState().getConfig(GuideBotState.GUIDES) ?? { lastRunAt: Date.now(), mined: {}, digest: {} };
    for (const item of proposed) {
        const sent = await Notifier.send("digest", channel, { embeds: [itemEmbed(item, await evidenceText(holder, item), "Proposed by the guide agent. Unreviewed proposals return to the candidates after four weeks.")], components: [buttons(item.id)], allowedMentions: { parse: [] } });
        state.digest[item.id] = { channelId: channel.id, messageId: sent.id };
    }
    holder.getBotState().setConfig(GuideBotState.GUIDES, state);
}

/** Applies a maintainer's decision to one item and updates its digest message. */
async function applyDecision(holder: GuildHolder, interaction: ButtonInteraction | ModalSubmitInteraction, itemId: string, change: (item: GuideItem) => string): Promise<void> {
    let decided: GuideItem | null = null;
    let label = "";
    await changeGuides(holder, `decision on ${itemId}`, files => {
        const item = files.items.find(candidate => candidate.id === itemId);
        if (!item || item.status !== "proposed") return false;
        label = change(item);
        decided = item;
        return true;
    });
    const item = decided as GuideItem | null;
    if (!item) {
        await answerEphemeral(interaction, "That proposal was already decided or has expired.");
        return;
    }
    await answerEphemeral(interaction, `${label}.`);
    const message = interaction.message;
    if (message) {
        await message.edit({ embeds: [itemEmbed(item, await evidenceText(holder, item), `${label} by ${interaction.user.username}.`)], components: [] }).catch(() => { });
    }
}

async function guard(holder: GuildHolder, interaction: ButtonInteraction | ModalSubmitInteraction): Promise<boolean> {
    if (isGuideMaintainer(interaction, holder)) return true;
    await answerEphemeral(interaction, "Only the archive's editors and guide maintainers decide guide items.");
    return false;
}

export class GuideAcceptButton implements Button<string> {
    readonly customId = decide;
    getID() { return this.customId.id; }
    getBuilder(itemId: string) { return new ButtonBuilder().setCustomId(decide.write(itemId)).setLabel("Accept").setStyle(ButtonStyle.Success); }
    async execute(holder: GuildHolder, interaction: ButtonInteraction, itemId: string): Promise<void> {
        if (!(await guard(holder, interaction))) return;
        await applyDecision(holder, interaction, itemId, item => {
            item.status = "accepted";
            delete item.expiresAt;
            item.history.push({ at: Date.now(), by: interaction.user.id, action: "accepted" });
            return "Accepted";
        });
    }
}

export class GuideEditButton implements Button<string> {
    readonly customId = editId;
    getID() { return this.customId.id; }
    getBuilder(itemId: string) { return new ButtonBuilder().setCustomId(editId.write(itemId)).setLabel("Edit").setStyle(ButtonStyle.Secondary); }
    async execute(holder: GuildHolder, interaction: ButtonInteraction, itemId: string): Promise<void> {
        if (!(await guard(holder, interaction))) return;
        const item = (await readGuides(holder)).items.find(candidate => candidate.id === itemId);
        if (!item || item.status !== "proposed") {
            await answerEphemeral(interaction, "That proposal was already decided or has expired.");
            return;
        }
        await interaction.showModal(new GuideEditModal().getBuilder(item));
    }
}

export class GuideRejectButton implements Button<string> {
    readonly customId = rejectId;
    getID() { return this.customId.id; }
    getBuilder(itemId: string) { return new ButtonBuilder().setCustomId(rejectId.write(itemId)).setLabel("Reject").setStyle(ButtonStyle.Danger); }
    async execute(holder: GuildHolder, interaction: ButtonInteraction, itemId: string): Promise<void> {
        if (!(await guard(holder, interaction))) return;
        await interaction.showModal(new GuideRejectModal().getBuilder(itemId));
    }
}

/** Edit, then accept: the maintainer's wording becomes the item. */
export class GuideEditModal implements Modal<string> {
    readonly customId = editModalId;
    getID() { return this.customId.id; }
    getBuilder(item: GuideItem): ModalBuilder {
        const text = new TextInputBuilder().setCustomId("text").setStyle(TextInputStyle.Paragraph).setMaxLength(500).setValue(item.text.slice(0, 500)).setRequired(true);
        const strength = new TextInputBuilder().setCustomId("strength").setStyle(TextInputStyle.Short).setMaxLength(8).setValue(item.strength).setRequired(true);
        return new ModalBuilder().setCustomId(editModalId.write(item.id)).setTitle("Edit and accept")
            .addLabelComponents(
                new LabelBuilder().setLabel("Item").setTextInputComponent(text),
                new LabelBuilder().setLabel("Strength: must, should or consider").setTextInputComponent(strength),
            );
    }
    async execute(holder: GuildHolder, interaction: ModalSubmitInteraction, itemId: string): Promise<void> {
        if (!(await guard(holder, interaction))) return;
        const text = interaction.fields.getTextInputValue("text").trim();
        const strength = interaction.fields.getTextInputValue("strength").trim().toLowerCase();
        if (text.length < 10 || !["must", "should", "consider"].includes(strength)) {
            await answerEphemeral(interaction, "An item needs at least ten characters, and a strength of must, should or consider.");
            return;
        }
        await applyDecision(holder, interaction, itemId, item => {
            item.text = text;
            item.strength = strength as GuideItem["strength"];
            item.status = "accepted";
            delete item.expiresAt;
            item.history.push({ at: Date.now(), by: interaction.user.id, action: "edited" }, { at: Date.now(), by: interaction.user.id, action: "accepted" });
            return "Edited and accepted";
        });
    }
}

/** Rejected with a reason, which the agent is given as a standing negative example (§5.5.4). */
export class GuideRejectModal implements Modal<string> {
    readonly customId = rejectModalId;
    getID() { return this.customId.id; }
    getBuilder(itemId: string): ModalBuilder {
        const reason = new TextInputBuilder().setCustomId("reason").setStyle(TextInputStyle.Paragraph).setMaxLength(300).setRequired(true);
        return new ModalBuilder().setCustomId(rejectModalId.write(itemId)).setTitle("Reject").addLabelComponents(new LabelBuilder().setLabel("Why").setTextInputComponent(reason));
    }
    async execute(holder: GuildHolder, interaction: ModalSubmitInteraction, itemId: string): Promise<void> {
        if (!(await guard(holder, interaction))) return;
        const reason = interaction.fields.getTextInputValue("reason").trim();
        await applyDecision(holder, interaction, itemId, item => {
            item.status = "rejected";
            item.reason = reason;
            delete item.expiresAt;
            item.history.push({ at: Date.now(), by: interaction.user.id, action: "rejected", note: reason });
            return "Rejected";
        });
    }
}
