import { editableText } from "../ui/DiscordLimits.js";
import { choiceValue, singleChoice } from "../ui/ModalChoices.js";
import { clip } from "../ui/Design.js";
import { checkedEdit } from "../ui/Outbound.js";
import { color } from "../ui/Colors.js";
import { ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder, LabelBuilder, MessageFlags, ModalBuilder, TextInputBuilder, TextInputStyle, type ButtonInteraction, type ModalSubmitInteraction } from "discord.js";
import { codec } from "../components/CustomIds.js";
import { GuildConfigs } from "../config/GuildConfigs.js";
import { isFeatureOn } from "../features/Features.js";
import { WorkQueue } from "../utils/WorkQueue.js";
import type { GuildHolder } from "../GuildHolder.js";
import type { Button } from "../interface/Button.js";
import type { Modal } from "../interface/Modal.js";
import { answerEphemeral } from "../interaction/Reply.js";
import { Notifier } from "../notify/Notifier.js";
import { isGuideMaintainer } from "./GuideAccess.js";
import { GuideBotState } from "./GuideState.js";
import { changeGuides, readGuides } from "./GuideStore.js";
import { GUIDE_STRENGTHS, type GuideFiles, type GuideItem } from "./GuideTypes.js";

/**
 * The weekly guide digest (decision 91): one message per proposed item in the guide digest channel, with Accept, Edit
 * and Reject, with the evidence alongside the item. A decision edits the message to say who
 * decided what; the items and the rendered guide are committed to the archive repository.
 */

const decide = codec<string>("gd-a", id => [id], args => args[0] ?? null);
const editId = codec<string>("gd-e", id => [id], args => args[0] ?? null);
const rejectId = codec<string>("gd-r", id => [id], args => args[0] ?? null);
const editModalId = codec<string>("gd-em", id => [id], args => args[0] ?? null);
const rejectModalId = codec<string>("gd-rm", id => [id], args => args[0] ?? null);
const DIGEST_LAYOUT = 2;

function itemEmbed(item: GuideItem, evidence: string, decision?: string): EmbedBuilder {
    const details = `**${item.scope.category}** · ${item.kind} · ${item.strength}`;
    const expiry = !decision && item.status === "proposed" && item.expiresAt !== undefined
        ? Math.floor(item.expiresAt / 1000) : undefined;
    const description = [
        details,
        expiry !== undefined && `Expires <t:${expiry}:R> · <t:${expiry}:f>`,
        `\n${item.text}`,
        `\n**Why**\n${item.rationale}`,
        item.newEvidence && `\n**New evidence**\n${item.newEvidence}`,
        `\n**Evidence**\n${evidence}`,
    ].filter(Boolean).join("\n");
    return new EmbedBuilder()
        .setTitle("Testing Guide Suggestion")
        .setDescription(clip(description, 4000))
        .setFooter({ text: clip(decision ?? `Proposed by LlamaBot · ${item.id}`, 2048) })
        .setColor(item.status === "accepted" ? color.ready : item.status === "rejected" ? color.warning : color.blue);
}

function buttons(item: GuideItem): ActionRowBuilder<ButtonBuilder> {
    const itemId = item.id;
    if (item.conflictWith) {
        return new ActionRowBuilder<ButtonBuilder>().addComponents(
            new ButtonBuilder().setCustomId(rejectId.write(itemId)).setLabel("Dismiss conflict").setStyle(ButtonStyle.Secondary));
    }
    return new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder().setCustomId(decide.write(itemId)).setLabel("Accept").setStyle(ButtonStyle.Success),
        new ButtonBuilder().setCustomId(editId.write(itemId)).setLabel("Edit").setStyle(ButtonStyle.Secondary),
        new ButtonBuilder().setCustomId(rejectId.write(itemId)).setLabel("Reject").setStyle(ButtonStyle.Danger),
    );
}

/** Both the shared digest and /guide review use the same evidence and buttons. */
export function reviewable(item: GuideItem, now = Date.now()): boolean {
    return item.status === "proposed" && (item.expiresAt === undefined || item.expiresAt > now);
}

export function guideReviewMessage(files: GuideFiles, item: GuideItem, footer?: string) {
    const lines = item.evidence.map(id => {
        const observation = files.observations.find(candidate => candidate.id === id);
        if (!observation) return `- ${id}`;
        const citations = observation.cites.flatMap(cite => [
            cite.feedbackId && `feedback ${cite.feedbackId}`, cite.revisionId && `draft edit ${cite.revisionId}`,
            cite.timeline !== undefined && `timeline ${cite.timeline}`, cite.reviewId && "pre-review",
            cite.postCode && `${cite.postCode} · ${cite.section}`,
        ].filter(Boolean));
        return `- ${observation.text} (<#${observation.submissionId}> · ${citations.join(", ")})`;
    });
    if (item.conflictWith) {
        const current = files.items.find(candidate => candidate.id === item.conflictWith);
        lines.unshift(`**Possible conflict with ${item.conflictWith}** — ${current?.text ?? "See the accepted guide."}\nThe accepted item stays in place. A maintainer can retire it separately.`);
    }
    return {
        embeds: [itemEmbed(item, lines.join("\n") || "(none)", footer)],
        components: footer ? [] : [buttons(item)],
        allowedMentions: { parse: [] as never[] },
    };
}

const deliveries = new WeakMap<GuildHolder, WorkQueue>();

/** Discord footers are plain text. Resolve the reviewer without writing display names into the archive. */
async function decisionFooter(holder: GuildHolder, item: GuideItem): Promise<string> {
    if (item.status === "candidate" || item.status === "proposed") return "Expired";
    const action = item.status === "rejected" && item.conflictWith ? "Conflict dismissed"
        : item.status[0].toUpperCase() + item.status.slice(1);
    const decision = item.history.findLast(event => event.action === item.status ||
        (item.status === "accepted" && event.action === "added"));
    if (!decision || decision.by === "agent") return action;
    const members = holder.getGuild().members;
    const reviewer = members.cache.get(decision.by) ?? await members.fetch(decision.by).catch(() => null);
    return `${action} by ${reviewer?.displayName || "a guide maintainer"}`;
}

/** A retry sends only unsent items. Update old messages after a decision or expiry, even if made through /guide review. */
export async function postGuideDigest(holder: GuildHolder, now = Date.now(), decisionsOnly = false): Promise<void> {
    const channelId = holder.getConfigManager().getConfig(GuildConfigs.GUIDE_DIGEST_CHANNEL_ID);
    if (!channelId || !isFeatureOn(holder, "testingGuides")) return;
    const queue = deliveries.get(holder) ?? new WorkQueue();
    deliveries.set(holder, queue);
    await queue.run(async () => {
        const files = await readGuides(holder);
        const state = holder.getBotState();
        const read = () => state.getConfig(GuideBotState.GUIDES) ?? { lastRunAt: 0, mined: {}, digest: {} };
        if (!files.items.some(item => reviewable(item, now) || read().digest[item.id])) return;
        const channel = await holder.getGuild().channels.fetch(channelId);
        if (!channel?.isSendable()) return;
        for (const item of files.items) {
            if (!isFeatureOn(holder, "testingGuides") || holder.getConfigManager().getConfig(GuildConfigs.GUIDE_DIGEST_CHANNEL_ID) !== channelId) return;
            const previous = read().digest[item.id];
            const open = reviewable(item, now);
            const posted = previous?.channelId === channel.id;
            if (open && (decisionsOnly || (posted && previous.layout === DIGEST_LAYOUT))) continue;
            if (!open && !posted) continue;
            let messageId: string | undefined;
            if (!posted) {
                const sent = await Notifier.send("digest", channel, guideReviewMessage(files, item));
                messageId = sent.id;
            } else {
                // Refresh older open cards in place once, keeping their links and decision buttons.
                const label = open ? undefined : await decisionFooter(holder, item);
                await channel.messages.edit(previous.messageId, await checkedEdit(guideReviewMessage(files, item, label))).catch(error => {
                    if (error?.code !== 10008) throw error;
                });
                if (open) messageId = previous.messageId;
            }
            const updated = read();
            if (messageId) updated.digest[item.id] = { channelId: channel.id, messageId, layout: DIGEST_LAYOUT };
            else delete updated.digest[item.id];
            state.setConfig(GuideBotState.GUIDES, updated);
            await state.saveConfig();
        }
    });
}

async function applyDecision(holder: GuildHolder, interaction: ButtonInteraction | ModalSubmitInteraction, itemId: string,
    change: (item: GuideItem) => string, allowConflict = false): Promise<void> {
    const privateView = interaction.message?.flags.has(MessageFlags.Ephemeral);
    if (privateView && (interaction.isButton() || interaction.isFromMessage())) await interaction.deferUpdate();
    else await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    let label = "";
    await changeGuides(holder, `decision on ${itemId}`, files => {
        const item = files.items.find(candidate => candidate.id === itemId);
        if (!item || !reviewable(item) || (item.conflictWith && !allowConflict)) return false;
        label = change(item);
        return true;
    });
    const content = label ? `${label}.` : "That proposal has expired or is no longer available for this action.";
    await interaction.editReply({ content, components: [], embeds: [], allowedMentions: { parse: [] } });
    await postGuideDigest(holder, Date.now(), true).catch(error => console.error("Guide digest update failed:", error));
}

async function guard(holder: GuildHolder, interaction: ButtonInteraction | ModalSubmitInteraction): Promise<boolean> {
    if (!isFeatureOn(holder, "testingGuides")) {
        await answerEphemeral(interaction, "Testing guides are turned off in this archive.");
        return false;
    }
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
        if (!item || item.conflictWith || !reviewable(item)) {
            await answerEphemeral(interaction, "That proposal was already decided or has expired.");
            return;
        }
        await interaction.showModal(new GuideEditModal().getBuilder(item));
    }
}

function rejectProposal(holder: GuildHolder, interaction: ButtonInteraction | ModalSubmitInteraction, itemId: string, note?: string) {
    return applyDecision(holder, interaction, itemId, item => {
        item.status = "rejected";
        if (note) item.reason = note;
        delete item.expiresAt;
        item.history.push({ at: Date.now(), by: interaction.user.id, action: "rejected", ...(note ? { note } : {}) });
        return item.conflictWith ? "Conflict dismissed" : "Rejected";
    }, true);
}

export class GuideRejectButton implements Button<string> {
    readonly customId = rejectId;
    getID() { return this.customId.id; }
    getBuilder(itemId: string) { return new ButtonBuilder().setCustomId(rejectId.write(itemId)).setLabel("Reject").setStyle(ButtonStyle.Danger); }
    async execute(holder: GuildHolder, interaction: ButtonInteraction, itemId: string): Promise<void> {
        if (!(await guard(holder, interaction))) return;
        await rejectProposal(holder, interaction, itemId);
    }
}

const strengthOptions = GUIDE_STRENGTHS.map(value => {
    const descriptions = {
        must: "Essential for this category",
        should: "Recommended in most cases",
        consider: "Useful when it applies",
    };
    return { value, label: value[0].toUpperCase() + value.slice(1), description: descriptions[value] };
});

/** Edit, then accept: the maintainer's wording becomes the item. */
export class GuideEditModal implements Modal<string> {
    readonly customId = editModalId;
    getID() { return this.customId.id; }
    getBuilder(item: GuideItem): ModalBuilder {
        const text = new TextInputBuilder().setCustomId("text").setStyle(TextInputStyle.Paragraph)
            .setMinLength(10).setMaxLength(500).setValue(editableText(item.text, "The guide item", 500)).setRequired(true);
        return new ModalBuilder().setCustomId(editModalId.write(item.id)).setTitle("Edit and accept")
            .addLabelComponents(
                new LabelBuilder().setLabel("Item").setTextInputComponent(text),
                singleChoice("strength", "Strength", strengthOptions, item.strength),
            );
    }
    async execute(holder: GuildHolder, interaction: ModalSubmitInteraction, itemId: string): Promise<void> {
        if (!(await guard(holder, interaction))) return;
        const text = interaction.fields.getTextInputValue("text").trim();
        const value = choiceValue(interaction.fields, "strength")?.toLowerCase();
        const strength = GUIDE_STRENGTHS.find(option => option === value);
        if (text.length < 10 || text.length > 500 || !strength) {
            await answerEphemeral(interaction, "Write 10 to 500 characters and choose a strength.");
            return;
        }
        await applyDecision(holder, interaction, itemId, item => {
            item.text = text;
            item.strength = strength;
            item.status = "accepted";
            delete item.expiresAt;
            item.history.push({ at: Date.now(), by: interaction.user.id, action: "edited" }, { at: Date.now(), by: interaction.user.id, action: "accepted" });
            return "Edited and accepted";
        });
    }
}

/** Honor notes submitted from a rejection form that was already open before the one-click button. */
export class GuideRejectModal implements Modal<string> {
    readonly customId = rejectModalId;
    getID() { return this.customId.id; }
    getBuilder(itemId: string): ModalBuilder {
        const reason = new TextInputBuilder().setCustomId("reason").setStyle(TextInputStyle.Paragraph).setMaxLength(300).setRequired(false);
        return new ModalBuilder().setCustomId(rejectModalId.write(itemId)).setTitle("Reject").addLabelComponents(new LabelBuilder().setLabel("Note (optional)").setTextInputComponent(reason));
    }
    async execute(holder: GuildHolder, interaction: ModalSubmitInteraction, itemId: string): Promise<void> {
        if (!(await guard(holder, interaction))) return;
        await rejectProposal(holder, interaction, itemId, interaction.fields.getTextInputValue("reason").trim());
    }
}
