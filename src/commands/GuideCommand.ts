import { editableText } from "../ui/DiscordLimits.js";
import { card, clip } from "../ui/Design.js";
import { sendEmbeds } from "../submissions/sections/PanelViews.js";
import { splitText } from "../review/MessagePacking.js";
import { beginTool, type ToolInteraction, type ToolFields } from "../interaction/ToolInput.js";
import { randomUUID } from "node:crypto";
import { ChatInputCommandInteraction, InteractionContextType, LabelBuilder, MessageFlags, ModalBuilder, ModalSubmitInteraction, SlashCommandBuilder, TextInputBuilder, TextInputStyle } from "discord.js";
import { bare } from "../components/CustomIds.js";
import { isFeatureOn } from "../features/Features.js";
import type { GuildHolder } from "../GuildHolder.js";
import { isGuideMaintainer } from "../guides/GuideAccess.js";
import { runGuideAgent } from "../guides/GuideAgent.js";
import { renderGuide } from "../guides/GuideCheck.js";
import { guideReviewMessage, reviewable } from "../guides/GuideDigest.js";
import { changeGuides, readGuides } from "../guides/GuideStore.js";
import { GUIDE_STRENGTHS, type GuideItem } from "../guides/GuideTypes.js";
import type { Command } from "../interface/Command.js";
import type { Modal } from "../interface/Modal.js";
import { answerEphemeral } from "../interaction/Reply.js";

/**
 * `/guide` (testingGuides; plan §5.5): read a category's guide (accepted items only), and for maintainers add an item by
 * hand, see or change the charter, lock, unlock or retire an item, and run the guide agent now. Every answer is
 * private; changes are committed to the archive repository.
 */
export class GuideCommand implements Command {
    usesThreadQueue() { return false; }

    getID(): string {
        return "guide";
    }

    isAvailable(guildHolder: GuildHolder): boolean {
        return isFeatureOn(guildHolder, "testingGuides");
    }

    getBuilder(_guildHolder: GuildHolder): SlashCommandBuilder {
        const builder = new SlashCommandBuilder().setName(this.getID()).setDescription("The archive's testing guides").setContexts(InteractionContextType.Guild);
        builder.addSubcommand(sub => sub.setName("show").setDescription("Show the testing guide of an archive channel")
            .addStringOption(option => option.setName("category").setDescription("The archive channel's code").setRequired(true))
            .addIntegerOption(option => option.setName("page").setDescription("Page of accepted items").setMinValue(1)));
        builder.addSubcommand(sub => sub.setName("review").setDescription("Review a proposed guide item with its evidence (maintainers)")
            .addStringOption(option => option.setName("category").setDescription("Only proposals for this archive channel code"))
            .addIntegerOption(option => option.setName("page").setDescription("One proposal per page, oldest first").setMinValue(1)));
        builder.addSubcommand(sub => sub.setName("add").setDescription("Add an item by hand (maintainers)")
            .addStringOption(option => option.setName("category").setDescription("The archive channel's code").setRequired(true))
            .addStringOption(option => option.setName("kind").setDescription("What kind of item").setRequired(true)
                .addChoices(...["test-set", "procedure", "check", "pitfall", "limit"].map(value => ({ name: value, value }))))
            .addStringOption(option => option.setName("strength").setDescription("How strong").setRequired(true)
                .addChoices(...GUIDE_STRENGTHS.map(value => ({ name: value, value }))))
            .addStringOption(option => option.setName("text").setDescription("The item").setRequired(true).setMinLength(10).setMaxLength(500)));
        builder.addSubcommand(sub => sub.setName("charter").setDescription("Show or change the guide charter (maintainers change it)"));
        builder.addSubcommand(sub => sub.setName("lock").setDescription("Lock an item so the agent never proposes changing it (maintainers)")
            .addStringOption(option => option.setName("item").setDescription("The item's id").setRequired(true)));
        builder.addSubcommand(sub => sub.setName("unlock").setDescription("Unlock an item (maintainers)")
            .addStringOption(option => option.setName("item").setDescription("The item's id").setRequired(true)));
        builder.addSubcommand(sub => sub.setName("retire").setDescription("Retire an accepted item (maintainers)")
            .addStringOption(option => option.setName("item").setDescription("The item's id").setRequired(true))
            .addStringOption(option => option.setName("reason").setDescription("Why").setRequired(true).setMaxLength(300)));
        builder.addSubcommand(sub => sub.setName("run").setDescription("Run the guide agent now (maintainers)"));
        return builder;
    }

    async execute(guildHolder: GuildHolder, interaction: ChatInputCommandInteraction): Promise<void> {
        return this.run(guildHolder, interaction, interaction.options);
    }

    async run(guildHolder: GuildHolder, interaction: ToolInteraction, options: ToolFields): Promise<void> {
        if (!this.isAvailable(guildHolder)) return answerEphemeral(interaction, "Testing guides are turned off in this archive.");
        const sub = options.getSubcommand();
        if (sub === "show") {
            await beginTool(interaction);
            const code = options.getString("category", true).trim().toUpperCase();
            const channels = await guildHolder.getRepositoryManager().getChannelReferences();
            const channel = channels.find(candidate => candidate.code.toUpperCase() === code);
            if (!channel) return void await interaction.editReply("Use an archive channel code from this server.");
            const files = await readGuides(guildHolder);
            const items = files.items.filter(item => item.status === "accepted" && item.scope.category === channel.code);
            const page = options.getInteger("page") ?? 1;
            const pages = Math.max(1, Math.ceil(items.length / 6));
            if (page > pages) return void await interaction.editReply("No more accepted items on this page.");
            const text = renderGuide(channel.name, items.slice((page - 1) * 6, page * 6)).replace(/<!-- ([\w-]+) -->/g, "· \x60$1\x60");
            const body = text.replace(/^# .*\n/,"").trim();
            const embeds = splitText(body,4096).map(part => card(`Testing guide · ${channel.name}`, "sand", part));
            if (pages > 1) embeds.at(-1)?.setFooter({ text: `${clip(code,120)} · Page ${page} of ${pages}` });
            await sendEmbeds(interaction, embeds);
            return;
        }
        if (sub === "charter" && !isGuideMaintainer(interaction, guildHolder)) {
            const charter = (await readGuides(guildHolder)).charter;
            await sendEmbeds(interaction, splitText(charter || "Empty charter",4096).map(part => card("Testing charter","sand",part)));
            return;
        }
        if (!isGuideMaintainer(interaction, guildHolder)) {
            await answerEphemeral(interaction, "Only the archive's editors and guide maintainers change the guides.");
            return;
        }
        if (sub === "charter") {
            await interaction.showModal(new GuideCharterModal().getBuilder((await readGuides(guildHolder)).charter));
            return;
        }
        await beginTool(interaction);
        if (sub === "review") {
            const code = options.getString("category")?.trim().toUpperCase();
            const page = options.getInteger("page") ?? 1;
            const files = await readGuides(guildHolder);
            const proposals = files.items.filter(item => reviewable(item) && (!code || item.scope.category.toUpperCase() === code));
            const item = proposals[page - 1];
            if (!item) return void await interaction.editReply(page > 1 ? "No more proposals on this page." : "No guide proposals awaiting review.");
            await interaction.editReply({ content: `Proposal ${page} of ${proposals.length}`, ...guideReviewMessage(files, item) });
            return;
        }
        if (sub === "run") {
            const result = await runGuideAgent(guildHolder);
            const retry = result.incomplete ? " Some records or drafts need another pass. You can still add items by hand." : "";
            await interaction.editReply(`The guide agent noted ${result.observations} observations and proposed ${result.proposals} items.${retry} Review them with /guide review.`);
            return;
        }
        const now = Date.now();
        const by = interaction.user.id;
        let outcome = "Nothing changed: no such item, or it is not in a state that allows it.";
        if (sub === "add") {
            const input = options.getString("category", true).trim().toUpperCase();
            const code = (await guildHolder.getRepositoryManager().getChannelReferences()).find(channel => channel.code.toUpperCase() === input)?.code;
            if (!code) return void await interaction.editReply("Use an archive channel code from this server.");
            const text = options.getString("text", true).trim();
            if (text.length < 10) return void await interaction.editReply("An item needs at least ten characters.");
            const item: GuideItem = {
                id: `g-${randomUUID().slice(0, 8)}`,
                kind: options.getString("kind", true) as GuideItem["kind"],
                strength: options.getString("strength", true) as GuideItem["strength"],
                text,
                scope: { category: code },
                rationale: "Added by a maintainer.",
                evidence: [],
                status: "accepted",
                history: [{ at: now, by, action: "added" }],
            };
            await changeGuides(guildHolder, `added ${item.id}`, files => { files.items.push(item); return true; });
            outcome = `Added item \`${item.id}\` to the ${code} guide.`;
        } else {
            const id = options.getString("item", true).trim();
            await changeGuides(guildHolder, `${sub} ${id}`, files => {
                const item = files.items.find(candidate => candidate.id === id);
                if (!item) return false;
                if (sub === "lock" || sub === "unlock") {
                    item.locked = sub === "lock";
                    item.history.push({ at: now, by, action: sub === "lock" ? "locked" : "unlocked" });
                    outcome = `Item \`${id}\` ${sub === "lock" ? "locked" : "unlocked"}.`;
                    return true;
                }
                if (sub === "retire" && item.status === "accepted") {
                    item.status = "retired";
                    item.reason = options.getString("reason", true);
                    item.history.push({ at: now, by, action: "retired", note: item.reason });
                    outcome = `Item \`${id}\` retired.`;
                    return true;
                }
                return false;
            });
        }
        await interaction.editReply({ content: outcome, allowedMentions: { parse: [] } });
    }
}

/** The charter, edited by a maintainer (§5.5.3). */
export class GuideCharterModal implements Modal<void> {
    readonly customId = bare("gd-charter");
    getID() { return this.customId.id; }
    getBuilder(charter: string): ModalBuilder {
        const text = new TextInputBuilder().setCustomId("charter").setStyle(TextInputStyle.Paragraph).setMaxLength(4000).setValue(editableText(charter, "The charter")).setRequired(true);
        return new ModalBuilder().setCustomId(this.customId.write()).setTitle("Guide charter").addLabelComponents(new LabelBuilder().setLabel("What belongs in this archive's guides").setTextInputComponent(text));
    }
    async execute(holder: GuildHolder, interaction: ModalSubmitInteraction): Promise<void> {
        if (!isFeatureOn(holder, "testingGuides")) return answerEphemeral(interaction, "Testing guides are turned off in this archive.");
        if (!isGuideMaintainer(interaction, holder)) {
            await answerEphemeral(interaction, "Only the archive's editors and guide maintainers change the charter.");
            return;
        }
        const charter = interaction.fields.getTextInputValue("charter").trim();
        if (!charter) return answerEphemeral(interaction, "The charter cannot be empty.");
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        await changeGuides(holder, "charter changed", files => { files.charter = charter; return true; });
        await interaction.editReply("Charter saved.");
    }
}
