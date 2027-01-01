import { button, buttons as actionRow, clip, silent } from "../ui/Design.js";
import type { ArchiveChannelReference } from "../archive/RepositoryConfigs.js";
import { checkedEdit } from "../ui/Outbound.js";
import { color } from "../ui/Colors.js";
import { ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder, LabelBuilder, MessageFlags, ModalBuilder, TextInputBuilder, TextInputStyle, type ButtonInteraction, type Interaction, type ModalSubmitInteraction } from "discord.js";
import { codec } from "../components/CustomIds.js";
import { GuildConfigs } from "../config/GuildConfigs.js";
import { isFeatureOn } from "../features/Features.js";
import { WorkQueue } from "../utils/WorkQueue.js";
import type { GuildHolder } from "../GuildHolder.js";
import type { Button } from "../interface/Button.js";
import type { Modal } from "../interface/Modal.js";
import { answerEphemeral } from "../interaction/Reply.js";
import { Notifier } from "../notify/Notifier.js";
import { decisionFooter, isGuideMaintainer } from "./GuideAccess.js";
import { categoryName, guideFields, pageId, readGuideEdits, scopeCode, scopeError, sourceCategories, type GuidePage } from "./GuideFields.js";
import { GuideBotState } from "./GuideState.js";
import { forumAddress, visibleGuideForum, guidePosts, syncGuideForum } from "./GuideForum.js";
import { changeGuides, readGuides } from "./GuideStore.js";
import { appliesTo, kindLabels, scopeKey, scopeLabel, strengthHelp, strengthLabels, type GuideFiles, type GuideItem } from "./GuideTypes.js";

/**
 * The weekly guide digest (decision 91): one message per proposed item in the guide digest channel, with Accept, Edit
 * and Reject, with the evidence alongside the item. A decision updates the message in place.
 * Only accepted items and their evidence reach the archive repository.
 */

const decide = codec<string>("gd-a", id => [id], args => args[0] ?? null);
const editId = codec<string>("gd-e", id => [id], args => args[0] ?? null);
const rejectId = codec<string>("gd-r", id => [id], args => args[0] ?? null);
const editModalId = codec<string>("gd-em", id => [id], args => args[0] ?? null);
const rejectModalId = codec<string>("gd-rm", id => [id], args => args[0] ?? null);
const DIGEST_LAYOUT = 3;

function itemEmbed(item: GuideItem, evidence: string, channels: readonly ArchiveChannelReference[], decision?: string): EmbedBuilder {
    const destination = categoryName(scopeKey(item.scope), channels) + (item.scope.guild ? "" : " only");
    const expiry = !decision && item.status === "proposed" && item.expiresAt !== undefined
        ? Math.floor(item.expiresAt / 1000) : undefined;
    const description = [
        `**${item.text}**\n`,
        `Applies to **${destination}**`,
        item.scope.tags?.length && `Tags · ${item.scope.tags.join(", ")}`,
        item.scope.version && `Version · ${item.scope.version}`,
        `${kindLabels[item.kind]} · **${strengthLabels[item.strength]}** · ${strengthHelp[item.strength]}`,
        expiry !== undefined && `Expires <t:${expiry}:R> · <t:${expiry}:f>`,
        `\n**Why this matters**\n${item.rationale}`,
        item.newEvidence && `\n**New evidence**\n${item.newEvidence}`,
        `\n**Evidence**\n${evidence}`,
    ].filter(Boolean).join("\n");
    return new EmbedBuilder()
        .setTitle("Testing Guide Suggestion")
        .setDescription(clip(description, 4000))
        .setFooter({ text: clip(decision ?? "Proposed by LlamaBot · Awaiting a decision", 2048) })
        .setColor(item.status === "accepted" ? color.ready : item.status === "rejected" ? color.warning : color.blue);
}

function buttons(item: GuideItem): ActionRowBuilder<ButtonBuilder> {
    const itemId = item.id;
    if (item.conflictWith) {
        return new ActionRowBuilder<ButtonBuilder>().addComponents(
            new ButtonBuilder().setCustomId(rejectId.write(itemId)).setLabel("Dismiss conflict").setStyle(ButtonStyle.Secondary));
    }
    return new ActionRowBuilder<ButtonBuilder>().addComponents(
        new GuideAcceptButton().getBuilder(itemId, item.scope.guild ? "Accept for whole server" : `Accept for ${item.scope.category}`),
        new GuideEditButton().getBuilder(itemId),
        new GuideRejectButton().getBuilder(itemId),
    );
}

/** Both the shared digest and /guide review use the same evidence and buttons. */
export function reviewable(item: GuideItem, now = Date.now()): boolean {
    return item.status === "proposed" && (item.expiresAt === undefined || item.expiresAt > now);
}

function forumButton(url: string) {
    return new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel("View forum post").setURL(url);
}

export function guideReviewMessage(files: GuideFiles, item: GuideItem, footer?: string, channels: readonly ArchiveChannelReference[] = [], forumURL?: string) {
    const lines = item.evidence.map(id => {
        const observation = files.observations.find(candidate => candidate.id === id);
        if (!observation) return "- Source no longer available.";
        const citations = observation.cites.flatMap(cite => [
            cite.feedbackId && "reader feedback", cite.revisionId && "draft edit",
            cite.timeline !== undefined && `timeline ${cite.timeline}`, cite.reviewId && "pre-review",
            cite.postCode && `${cite.postCode} · ${cite.section}`,
        ].filter(Boolean));
        return `- ${observation.text}\n  <#${observation.submissionId}> · ${citations.join(", ")}`;
    });
    if (item.conflictWith) {
        const current = files.items.find(candidate => candidate.id === item.conflictWith);
        lines.unshift(`**Possible conflict with ${item.conflictWith}** — ${current?.text ?? "See the accepted guide."}\nThe accepted item stays in place. A maintainer can retire it separately.`);
    }
    const embed = itemEmbed(item, lines.join("\n") || "(none)", channels, footer);
    const link = item.status === "accepted" && forumURL;
    if (link) embed.setURL(link);
    return {
        embeds: [embed],
        components: link ? [actionRow(forumButton(link))] : footer ? [] : [buttons(item)],
        allowedMentions: { parse: [] as never[] },
    };
}

const deliveries = new WeakMap<GuildHolder, WorkQueue>();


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
        // Accepted receipts remain linked to the guide. Only changed versions need another edit.
        const due = files.items.filter(item => {
            const previous = read().digest[item.id];
            const here = previous?.channelId === channelId;
            if (reviewable(item, now)) return !decisionsOnly && (!here || previous.layout !== DIGEST_LAYOUT);
            return here && (item.status !== "accepted" || previous.layout !== DIGEST_LAYOUT ||
                previous.acceptedVersion !== item.history.length || previous.forumURL !== forumAddress(holder, item.id));
        });
        if (!due.length) return;
        const channel = await holder.getGuild().channels.fetch(channelId);
        if (!channel?.isSendable()) return;
        const channels = await holder.getRepositoryManager().getChannelReferences();
        for (const item of due) {
            if (!isFeatureOn(holder, "testingGuides") || holder.getConfigManager().getConfig(GuildConfigs.GUIDE_DIGEST_CHANNEL_ID) !== channelId) return;
            const previous = read().digest[item.id];
            const open = reviewable(item, now);
            const posted = previous?.channelId === channel.id;
            const forumURL = item.status === "accepted" ? forumAddress(holder, item.id) : undefined;
            let messageId: string | undefined;
            if (!posted) {
                const sent = await Notifier.send("digest", channel, guideReviewMessage(files, item, undefined, channels));
                messageId = sent.id;
            } else {
                // Refresh older open cards in place once, keeping their links and decision buttons.
                const label = open ? undefined : await decisionFooter(holder, item);
                try {
                    await channel.messages.edit(previous.messageId, await checkedEdit(guideReviewMessage(files, item, label, channels, forumURL)));
                    if (open || item.status === "accepted") messageId = previous.messageId;
                } catch (error) {
                    if ((error as { code?: number })?.code !== 10008) throw error;
                }
            }
            const updated = read();
            if (messageId) updated.digest[item.id] = {
                channelId: channel.id, messageId, layout: DIGEST_LAYOUT,
                ...(item.status === "accepted" && { acceptedVersion: item.history.length, forumURL }),
            };
            else delete updated.digest[item.id];
            state.setConfig(GuideBotState.GUIDES, updated);
            await state.saveConfig();
        }
    });
}

/** Create the accepted thread before linking the staff card. Still record the decision if
 * the forum is unavailable. A later sync adds the link without reposting either message. */
export async function updateGuideMessages(holder: GuildHolder) {
    await syncGuideForum(holder).catch(error => console.error("Guide forum update failed:", error));
    await postGuideDigest(holder, Date.now(), true).catch(error => console.error("Guide digest update failed:", error));
}

async function applyDecision(holder: GuildHolder, interaction: ButtonInteraction | ModalSubmitInteraction, itemId: string,
    change: (item: GuideItem) => string, allowConflict = false): Promise<void> {
    const privateView = interaction.message?.flags.has(MessageFlags.Ephemeral);
    if (privateView && (interaction.isButton() || interaction.isFromMessage())) await interaction.deferUpdate();
    else await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    let label = "";
    const files = await changeGuides(holder, `decision on ${itemId}`, files => {
        const item = files.items.find(candidate => candidate.id === itemId);
        if (!item || !reviewable(item) || (item.conflictWith && !allowConflict)) return false;
        label = change(item);
        return true;
    });
    const content = label ? `${label}.` : "That proposal has expired or is no longer available for this action.";
    const remaining = privateView && files.items.filter(item => reviewable(item)).length;
    const next = remaining ? [actionRow(new GuideReviewPageButton().getBuilder({ page: 1 }, `Review remaining (${remaining})`))] : [];
    try {
        await interaction.editReply({ content, components: next, embeds: [], allowedMentions: silent });
    } finally {
        await updateGuideMessages(holder);
    }
    const url = label && forumAddress(holder, itemId);
    if (url && await visibleGuideForum(holder, interaction)) {
        await interaction.editReply({ content, components: [actionRow(forumButton(url)), ...next], embeds: [], allowedMentions: silent });
    }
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

/** Private navigation leaves the shared suggestion and everyone else's place untouched. */
export async function guideReviewPage(holder: GuildHolder, { page, category }: GuidePage, viewer?: Interaction) {
    const channels = await holder.getRepositoryManager().getChannelReferences();
    const code = category && scopeCode(category, channels);
    if (category && !code) return { content: scopeError, embeds: [], components: [], allowedMentions: silent };
    const files = await readGuides(holder);
    const pending = files.items.filter(item => reviewable(item) && (!code || appliesTo(item.scope, code)));
    const forum = await visibleGuideForum(holder, viewer);
    const members = forum ? Object.values(guidePosts(holder)).filter(post => post.forum === forum && !post.removed && post.status === "pending").length : 0;
    const inbox = members ? `\n${members} member proposal${members > 1 ? "s" : ""} awaiting review in <#${forum}>.` : "";
    const nav = new GuideReviewPageButton();
    const actions = [];
    const number = Math.min(page, pending.length);
    if (number > 1) actions.push(nav.getBuilder({ category: code, page: number - 1 }, "Previous"));
    if (number < pending.length) actions.push(nav.getBuilder({ category: code, page: number + 1 }, "Next"));
    if (code) actions.push(nav.getBuilder({ page: 1 }, "All suggestions"));
    const navigation = actions.length ? [actionRow(...actions)] : [];
    const filter = code ? ` · ${categoryName(code, channels)}` : "";
    const item = pending[number - 1];
    if (!item) return {
        content: members ? `No bot suggestions awaiting review${filter}.` + inbox
            : `No suggestions awaiting review${filter}. See accepted items with /guide show.`,
        embeds: [], components: navigation, allowedMentions: silent,
    };
    const card = guideReviewMessage(files, item, undefined, channels);
    return {
        ...card, content: `Suggestion ${number} of ${pending.length}${filter}` + inbox,
        components: [...card.components, ...navigation],
    };
}

export class GuideReviewPageButton implements Button<GuidePage> {
    readonly customId = pageId("gd-review-page");
    readonly queuesTarget = true;
    getID() { return this.customId.id; }
    getBuilder(request: GuidePage, label: string) { return button(this.customId.write(request), label); }
    async execute(holder: GuildHolder, interaction: ButtonInteraction, request: GuidePage) {
        if (!(await guard(holder, interaction))) return;
        await interaction.deferUpdate();
        await interaction.editReply(await guideReviewPage(holder, request, interaction));
    }
}

export class GuideAcceptButton implements Button<string> {
    readonly customId = decide;
    getID() { return this.customId.id; }
    getBuilder(itemId: string, label = "Accept") { return button(decide.write(itemId), label, ButtonStyle.Success); }
    async execute(holder: GuildHolder, interaction: ButtonInteraction, itemId: string): Promise<void> {
        if (!(await guard(holder, interaction))) return;
        await applyDecision(holder, interaction, itemId, item => {
            item.status = "accepted";
            delete item.expiresAt;
            item.history.push({ at: Date.now(), by: interaction.user.id, action: "accepted" });
            return `Accepted for ${scopeLabel(item.scope)}`;
        });
    }
}

export class GuideEditButton implements Button<string> {
    readonly customId = editId;
    getID() { return this.customId.id; }
    getBuilder(itemId: string) { return button(editId.write(itemId), "Edit & accept"); }
    async execute(holder: GuildHolder, interaction: ButtonInteraction, itemId: string): Promise<void> {
        if (!(await guard(holder, interaction))) return;
        const files = await readGuides(holder);
        const item = files.items.find(candidate => candidate.id === itemId);
        if (!item || item.conflictWith || !reviewable(item)) {
            await answerEphemeral(interaction, "That proposal was already decided or has expired.");
            return;
        }
        const channels = await holder.getRepositoryManager().getChannelReferences();
        await interaction.showModal(new GuideEditModal().getBuilder(item, channels, sourceCategories(files, item)));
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

/** Submitting the proposal form accepts the displayed wording and scope together. */
export class GuideEditModal implements Modal<string> {
    readonly customId = editModalId;
    getID() { return this.customId.id; }
    getBuilder(item: GuideItem, channels: readonly ArchiveChannelReference[] = [], sources = new Set<string>()): ModalBuilder {
        return new ModalBuilder().setCustomId(editModalId.write(item.id)).setTitle("Edit and accept")
            .addLabelComponents(...guideFields(item, channels, sources));
    }
    async execute(holder: GuildHolder, interaction: ModalSubmitInteraction, itemId: string): Promise<void> {
        if (!(await guard(holder, interaction))) return;
        const edits = readGuideEdits(interaction.fields, await holder.getRepositoryManager().getChannelReferences(), true);
        if (!edits) return answerEphemeral(interaction, "Write 10 to 500 characters and choose a valid strength, scope and type.");
        await applyDecision(holder, interaction, itemId, item => {
            const before = scopeLabel(item.scope);
            Object.assign(item, edits(item));
            item.status = "accepted";
            delete item.expiresAt;
            const at = Date.now(), by = interaction.user.id;
            const note = before !== scopeLabel(item.scope) ? `${before} → ${scopeLabel(item.scope)}` : undefined;
            item.history.push({ at, by, action: "edited", note }, { at, by, action: "accepted" });
            return `Edited and accepted for ${scopeLabel(item.scope)}`;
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
