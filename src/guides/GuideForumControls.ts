import { createHash } from "node:crypto";
import {
    ButtonStyle, ChannelSelectMenuBuilder, ChannelType, ComponentType, LabelBuilder, MessageFlags,
    ModalBuilder, TextInputBuilder, TextInputStyle, type ButtonInteraction, type Message, type ModalSubmitInteraction,
} from "discord.js";
import { codec } from "../components/CustomIds.js";
import type { GuildHolder } from "../GuildHolder.js";
import type { Button } from "../interface/Button.js";
import type { Modal } from "../interface/Modal.js";
import { answerEphemeral } from "../interaction/Reply.js";
import { button, silent } from "../ui/Design.js";
import { singleChoice } from "../ui/ModalChoices.js";
import { isGuideMaintainer } from "./GuideAccess.js";
import { openAcceptedEditor } from "./GuideBrowser.js";
import { guideInputValues, kindOptions, strengthOptions } from "./GuideFields.js";
import { forumIds, forumQueue, guidePosts, isGuideThread, refreshDecision, rememberPost } from "./GuideForum.js";
import { changeGuides, readGuides } from "./GuideStore.js";
import { guideScope, scopeLabel, WHOLE_SERVER, type GuideItem } from "./GuideTypes.js";

type Press = ButtonInteraction | ModalSubmitInteraction;
const stale = "That proposal changed or was already decided. Check the latest post.";
const access = "Only editors and guide maintainers can review testing checks.";
const stamp = (starter: Message) => createHash("sha256").update(JSON.stringify([
    starter.id, starter.author.id, starter.editedTimestamp, starter.content,
])).digest("hex").slice(0, 24);

function currentPost(holder: GuildHolder, interaction: Press, id: string) {
    if (interaction.guildId !== holder.getGuildId() || !interaction.channel?.isThread() ||
        !isGuideThread(holder, interaction.channel)) return;
    const post = guidePosts(holder)[id];
    if (!post || post.removed || post.thread !== interaction.channelId || post.forum !== interaction.channel.parentId ||
        !post.message || post.message !== interaction.message?.id) return;
    return post;
}

async function proposal(holder: GuildHolder, interaction: Press, id: string) {
    const post = currentPost(holder, interaction, id);
    if (!post?.member || post.status !== "pending" || !interaction.channel?.isThread()) return;
    const source = await interaction.channel.fetchStarterMessage({ force: true });
    if (source && source.id === post.thread && !source.author.bot && !source.webhookId) return { post, source };
}

export class ForumReviewButton implements Button<string> {
    readonly customId = forumIds.review;
    readonly queuesTarget = true;
    getID() { return this.customId.id; }
    getBuilder(id: string) { return button(this.customId.write(id), "Review & accept", ButtonStyle.Success); }
    async execute(holder: GuildHolder, interaction: ButtonInteraction, id: string) {
        if (!isGuideMaintainer(interaction, holder)) return answerEphemeral(interaction, access);
        const pending = await proposal(holder, interaction, id);
        if (!pending) return answerEphemeral(interaction, stale);
        await interaction.showModal(new ForumAcceptModal().getBuilder(id, pending.source));
    }
}

export class ForumEditButton implements Button<string> {
    readonly customId = forumIds.edit;
    readonly queuesTarget = true;
    getID() { return this.customId.id; }
    getBuilder(id: string) { return button(this.customId.write(id), "Edit guide item"); }
    async execute(holder: GuildHolder, interaction: ButtonInteraction, id: string) {
        if (currentPost(holder, interaction, id)?.status !== "accepted") return answerEphemeral(interaction, stale);
        await openAcceptedEditor(holder, interaction, id);
    }
}

export class ForumRejectButton implements Button<string> {
    readonly customId = forumIds.reject;
    readonly queuesTarget = true;
    getID() { return this.customId.id; }
    getBuilder(id: string) { return button(this.customId.write(id), "Reject"); }
    async execute(holder: GuildHolder, interaction: ButtonInteraction, id: string) {
        if (!isGuideMaintainer(interaction, holder)) return answerEphemeral(interaction, access);
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        const result = await forumQueue(holder).run(async () => {
            const post = currentPost(holder, interaction, id);
            if (!post?.member || post.status !== "pending" || (await readGuides(holder)).items.some(i => i.id === id)) return stale;
            const next = { ...post, status: "rejected" as const, decidedBy: interaction.user.id };
            await rememberPost(holder, id, next);
            await refreshDecision(holder, id, next);
            return "Rejected. The original post and replies are still available.";
        });
        await interaction.editReply({ content: result, allowedMentions: silent });
    }
}

type Target = { id: string; version: string };

export class ForumAcceptModal implements Modal<Target> {
    readonly customId = codec<Target>("gf-accept", value => [value.id, value.version], args =>
        args.length === 2 && /^g-\d{15,20}$/.test(args[0]) && /^[0-9a-f]{24}$/.test(args[1]) ? { id: args[0], version: args[1] } : null);
    getID() { return this.customId.id; }
    getBuilder(id: string, source: Message) {
        const text = new TextInputBuilder().setCustomId("text").setStyle(TextInputStyle.Paragraph)
            .setMinLength(10).setMaxLength(500).setRequired(true).setPlaceholder("Summarize this proposal as a clear, repeatable test.");
        const suggestion = source.content.trim();
        if (suggestion.length >= 10 && suggestion.length <= 500) text.setValue(suggestion);
        const forum = new ChannelSelectMenuBuilder().setCustomId("category").setChannelTypes(ChannelType.GuildForum)
            .setPlaceholder("Whole server").setRequired(false).setMinValues(0).setMaxValues(1);
        return new ModalBuilder().setCustomId(this.customId.write({ id, version: stamp(source) })).setTitle("Review and accept testing check")
            .addLabelComponents(
                new LabelBuilder().setLabel("Accepted instruction").setDescription("This wording will be published in the guide. Leave out names and private details.").setTextInputComponent(text),
                singleChoice("strength", "Strength", strengthOptions, "should"),
                singleChoice("kind", "Type of guidance", kindOptions, "check"),
                new LabelBuilder().setLabel("Applies to").setDescription("Leave blank for the whole server. Choose an archive forum for a category-specific check.")
                    .setChannelSelectMenuComponent(forum),
            );
    }
    async execute(holder: GuildHolder, interaction: ModalSubmitInteraction, { id, version }: Target) {
        if (!isGuideMaintainer(interaction, holder)) return answerEphemeral(interaction, access);
        const { text, strength, kind } = guideInputValues(interaction.fields);
        const category = interaction.fields.fields.get("category");
        if (!strength || !kind || text.length < 10 || text.length > 500 || /<[@#]|@everyone|@here/i.test(text)) {
            return answerEphemeral(interaction, "Choose the strength and type, and write 10 to 500 characters without mentions.");
        }
        if (category?.type !== ComponentType.ChannelSelect || (category.values?.length ?? 0) > 1) return answerEphemeral(interaction, "Choose one archive forum or leave it blank.");
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        const [channel] = category.values ?? [];
        const result = await forumQueue(holder).run(async () => {
            const pending = await proposal(holder, interaction, id);
            if (!pending || stamp(pending.source) !== version) return stale;
            const code = channel ? (await holder.getRepositoryManager().getChannelReferences()).find(c => c.id === channel)?.code : WHOLE_SERVER;
            if (!code) return "That forum is not an archive category. Open Review & accept again and choose an archive forum or leave it blank.";
            const item: GuideItem = {
                id, kind, text, strength, status: "accepted", scope: guideScope(code), evidence: [],
                rationale: "Proposed by a member in the testing guide forum.",
                history: [{ action: "accepted", by: interaction.user.id, at: Date.now() }],
            };
            let added = false;
            await changeGuides(holder, `accepted member proposal ${id}`, files => {
                if (!currentPost(holder, interaction, id) || files.items.some(old => old.id === id)) return false;
                files.items.push(item);
                added = true;
                return true;
            });
            if (!added) return stale;
            await refreshDecision(holder, id, pending.post, item);
            return `Accepted for **${scopeLabel(item.scope)}**. The instruction is now in /guide show.`;
        });
        await interaction.editReply({ content: result, allowedMentions: silent });
    }
}
