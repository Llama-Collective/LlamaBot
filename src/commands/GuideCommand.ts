import { editableText } from "../ui/DiscordLimits.js";
import { card, clip } from "../ui/Design.js";
import { sendEmbeds } from "../submissions/sections/PanelViews.js";
import { splitText } from "../review/MessagePacking.js";
import { beginTool, type ToolInteraction, type ToolFields } from "../interaction/ToolInput.js";
import { randomUUID } from "node:crypto";
import { type AutocompleteInteraction, ChatInputCommandInteraction, InteractionContextType, LabelBuilder, MessageFlags, ModalBuilder, ModalSubmitInteraction, SlashCommandBuilder, TextInputBuilder, TextInputStyle } from "discord.js";
import { bare } from "../components/CustomIds.js";
import { isFeatureOn } from "../features/Features.js";
import type { GuildHolder } from "../GuildHolder.js";
import { isGuideMaintainer } from "../guides/GuideAccess.js";
import { runGuideAgent } from "../guides/GuideAgent.js";
import { guidePage, openAcceptedEditor } from "../guides/GuideBrowser.js";
import { guideReviewPage, postGuideDigest } from "../guides/GuideDigest.js";
import { categoryName, scopeCode, scopeError } from "../guides/GuideFields.js";
import { changeGuides, readGuides } from "../guides/GuideStore.js";
import { GUIDE_KINDS, GUIDE_STRENGTHS, guideScope, kindLabels, scopeLabel, strengthHelp, strengthLabels, WHOLE_SERVER, type GuideItem } from "../guides/GuideTypes.js";
import type { Command } from "../interface/Command.js";
import type { Modal } from "../interface/Modal.js";
import { answerEphemeral } from "../interaction/Reply.js";

/**
 * `/guide` (testingGuides; plan §5.5): browse accepted items across the archive or in one category, and for maintainers add an item by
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
        builder.addSubcommand(sub => sub.setName("show").setDescription("Browse all accepted testing guide items or filter by category")
            .addStringOption(option => option.setName("category").setDescription("Show checks for one category, including those for the whole server").setAutocomplete(true))
            .addIntegerOption(option => option.setName("page").setDescription("Page of accepted items").setMinValue(1)));
        builder.addSubcommand(sub => sub.setName("review").setDescription("Review a proposed guide item with its evidence (maintainers)")
            .addStringOption(option => option.setName("category").setDescription("Suggestions that apply to this category, including server-wide ones").setAutocomplete(true))
            .addIntegerOption(option => option.setName("page").setDescription("One proposal per page, oldest first").setMinValue(1)));
        builder.addSubcommand(sub => sub.setName("add").setDescription("Add an accepted check for the whole server or one category (maintainers)")
            .addStringOption(option => option.setName("kind").setDescription("What kind of item").setRequired(true)
                .addChoices(...GUIDE_KINDS.map(value => ({ name: kindLabels[value], value }))))
            .addStringOption(option => option.setName("strength").setDescription("How strong").setRequired(true)
                .addChoices(...GUIDE_STRENGTHS.map(value => ({ name: `${strengthLabels[value]} · ${strengthHelp[value]}`, value }))))
            .addStringOption(option => option.setName("text").setDescription("What should the tester do?").setRequired(true).setMinLength(10).setMaxLength(500))
            .addStringOption(option => option.setName("category").setDescription("Leave blank for the whole server, or choose a single category").setAutocomplete(true)));
        builder.addSubcommand(sub => sub.setName("edit").setDescription("Edit an accepted instruction or change where it applies (maintainers)")
            .addStringOption(option => option.setName("item").setDescription("Search for the instruction to edit").setRequired(true).setAutocomplete(true))
            .addStringOption(option => option.setName("category").setDescription("Preselect a different category or Whole server in the edit form").setAutocomplete(true)));
        builder.addSubcommand(sub => sub.setName("charter").setDescription("Show or change the guide charter (maintainers change it)"));
        builder.addSubcommand(sub => sub.setName("lock").setDescription("Lock an item so the agent never proposes changing it (maintainers)")
            .addStringOption(option => option.setName("item").setDescription("Find an item by its wording or ID").setRequired(true).setAutocomplete(true)));
        builder.addSubcommand(sub => sub.setName("unlock").setDescription("Unlock an item (maintainers)")
            .addStringOption(option => option.setName("item").setDescription("Find a locked item by its wording or ID").setRequired(true).setAutocomplete(true)));
        builder.addSubcommand(sub => sub.setName("retire").setDescription("Retire an accepted item (maintainers)")
            .addStringOption(option => option.setName("item").setDescription("Find an accepted item by its wording or ID").setRequired(true).setAutocomplete(true))
            .addStringOption(option => option.setName("reason").setDescription("Why").setRequired(true).setMaxLength(300)));
        builder.addSubcommand(sub => sub.setName("run").setDescription("Run the guide agent now (maintainers)"));
        return builder;
    }

    async autocomplete(holder: GuildHolder, interaction: AutocompleteInteraction) {
        if (!this.isAvailable(holder)) return interaction.respond([]);
        const focused = interaction.options.getFocused(true);
        const query = focused.value.toString().trim().toLowerCase();
        const sub = interaction.options.getSubcommand();
        if (focused.name === "category") {
            const channels = await holder.getRepositoryManager().getChannelReferences();
            const choices = [WHOLE_SERVER, ...channels.map(channel => channel.code)]
                .map(value => ({ value, name: categoryName(value, channels) }));
            return interaction.respond(choices.filter(choice => choice.name.toLowerCase().includes(query) || choice.value === query)
                .sort((a, b) => Number(b.value.toLowerCase() === query) - Number(a.value.toLowerCase() === query)).slice(0, 25));
        }
        if (focused.name !== "item" || !isGuideMaintainer(interaction, holder)) return interaction.respond([]);
        const { items } = await readGuides(holder);
        const matches = items.filter(item => {
            if (sub === "unlock") return !!item.locked;
            if (sub === "lock") return !item.locked && ["accepted", "proposed"].includes(item.status);
            return item.status === "accepted";
        }).filter(item => [item.id, item.text, scopeLabel(item.scope)].some(value => value.toLowerCase().includes(query)));
        return interaction.respond(matches.slice(0, 25).map(item => ({
            value: item.id, name: clip(`${scopeLabel(item.scope)} · ${item.text.replace(/\s+/g, " ")}`, 100),
        })));
    }

    async execute(guildHolder: GuildHolder, interaction: ChatInputCommandInteraction): Promise<void> {
        return this.run(guildHolder, interaction, interaction.options);
    }

    async run(guildHolder: GuildHolder, interaction: ToolInteraction, options: ToolFields): Promise<void> {
        if (!this.isAvailable(guildHolder)) return answerEphemeral(interaction, "Testing guides are turned off in this archive.");
        const sub = options.getSubcommand();
        if (sub === "show") {
            await beginTool(interaction);
            await interaction.editReply(await guidePage(guildHolder, {
                category: options.getString("category") ?? undefined, page: options.getInteger("page") ?? 1,
            }, isGuideMaintainer(interaction, guildHolder)));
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
        if (sub === "edit") {
            await openAcceptedEditor(guildHolder, interaction, options.getString("item", true).trim(), options.getString("category") ?? undefined);
            return;
        }
        await beginTool(interaction);
        if (sub === "review") {
            await interaction.editReply(await guideReviewPage(guildHolder, {
                category: options.getString("category") ?? undefined, page: options.getInteger("page") ?? 1,
            }));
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
            const channels = await guildHolder.getRepositoryManager().getChannelReferences();
            const code = scopeCode(options.getString("category") ?? WHOLE_SERVER, channels);
            if (!code) return void await interaction.editReply(scopeError);
            const text = options.getString("text", true).trim();
            if (text.length < 10) return void await interaction.editReply("An item needs at least ten characters.");
            const item: GuideItem = {
                id: `g-${randomUUID().slice(0, 8)}`,
                kind: options.getString("kind", true) as GuideItem["kind"],
                strength: options.getString("strength", true) as GuideItem["strength"],
                text,
                scope: guideScope(code),
                rationale: "Added by a maintainer.",
                evidence: [],
                status: "accepted",
                history: [{ at: now, by, action: "added" }],
            };
            await changeGuides(guildHolder, `added ${item.id}`, files => { files.items.push(item); return true; });
            outcome = `Added to **${categoryName(code, channels)}**. Use /guide show to see the updated guide.`;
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
        if (sub === "retire") await postGuideDigest(guildHolder, Date.now(), true).catch(error => console.error("Guide digest update failed:", error));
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
