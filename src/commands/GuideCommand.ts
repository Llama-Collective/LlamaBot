import { randomUUID } from "node:crypto";
import { ChatInputCommandInteraction, InteractionContextType, LabelBuilder, ModalBuilder, ModalSubmitInteraction, SlashCommandBuilder, TextInputBuilder, TextInputStyle } from "discord.js";
import { bare } from "../components/CustomIds.js";
import { isFeatureOn } from "../features/Features.js";
import type { GuildHolder } from "../GuildHolder.js";
import { isGuideMaintainer } from "../guides/GuideAccess.js";
import { runGuideAgent } from "../guides/GuideAgent.js";
import { renderGuide } from "../guides/GuideCheck.js";
import { changeGuides, readGuides } from "../guides/GuideStore.js";
import type { GuideItem } from "../guides/GuideTypes.js";
import type { Command } from "../interface/Command.js";
import type { Modal } from "../interface/Modal.js";
import { answerEphemeral } from "../interaction/Reply.js";

/**
 * `/guide` (testingGuides; plan §5.5): read a category's guide (accepted items only), and for maintainers add an item by
 * hand, see or change the charter, lock, unlock or retire an item, and run the guide agent now. Every answer is
 * private; changes are committed to the archive repository.
 */
export class GuideCommand implements Command {
    getID(): string {
        return "guide";
    }

    isAvailable(guildHolder: GuildHolder): boolean {
        return isFeatureOn(guildHolder, "testingGuides");
    }

    getBuilder(_guildHolder: GuildHolder): SlashCommandBuilder {
        const builder = new SlashCommandBuilder().setName(this.getID()).setDescription("The archive's testing guides").setContexts(InteractionContextType.Guild);
        builder.addSubcommand(sub => sub.setName("show").setDescription("Show the testing guide of an archive channel")
            .addStringOption(option => option.setName("category").setDescription("The archive channel's code").setRequired(true)));
        builder.addSubcommand(sub => sub.setName("add").setDescription("Add an item by hand (maintainers)")
            .addStringOption(option => option.setName("category").setDescription("The archive channel's code").setRequired(true))
            .addStringOption(option => option.setName("kind").setDescription("What kind of item").setRequired(true)
                .addChoices(...["test-set", "procedure", "check", "pitfall", "limit"].map(value => ({ name: value, value }))))
            .addStringOption(option => option.setName("strength").setDescription("How strong").setRequired(true)
                .addChoices(...["must", "should", "consider"].map(value => ({ name: value, value }))))
            .addStringOption(option => option.setName("text").setDescription("The item").setRequired(true).setMaxLength(500)));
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
        const sub = interaction.options.getSubcommand();
        if (sub === "show") {
            const code = interaction.options.getString("category", true).trim().toUpperCase();
            const channels = await guildHolder.getRepositoryManager().getChannelReferences();
            const channel = channels.find(candidate => candidate.code.toUpperCase() === code);
            const files = await readGuides(guildHolder);
            const text = renderGuide(channel?.name ?? code, files.items.filter(item => item.scope.category.toUpperCase() === code));
            await answerEphemeral(interaction, text.slice(0, 1990));
            return;
        }
        if (sub === "charter" && !isGuideMaintainer(interaction, guildHolder)) {
            await answerEphemeral(interaction, (await readGuides(guildHolder)).charter.slice(0, 1990));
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
        if (sub === "run") {
            await interaction.deferReply({ flags: 64 });
            const result = await runGuideAgent(guildHolder);
            await answerEphemeral(interaction, `The guide agent noted ${result.observations} observations and proposed ${result.proposals} items.`);
            return;
        }
        await interaction.deferReply({ flags: 64 });
        const now = Date.now();
        const by = interaction.user.id;
        let outcome = "Nothing changed: no such item, or it is not in a state that allows it.";
        if (sub === "add") {
            const code = interaction.options.getString("category", true).trim().toUpperCase();
            const item: GuideItem = {
                id: `g-${randomUUID().slice(0, 8)}`,
                kind: interaction.options.getString("kind", true) as GuideItem["kind"],
                strength: interaction.options.getString("strength", true) as GuideItem["strength"],
                text: interaction.options.getString("text", true).trim(),
                scope: { category: code },
                rationale: "Added by a maintainer.",
                evidence: [],
                status: "accepted",
                history: [{ at: now, by, action: "added" }],
            };
            await changeGuides(guildHolder, `added ${item.id}`, files => { files.items.push(item); return true; });
            outcome = `Added item \`${item.id}\` to the ${code} guide.`;
        } else {
            const id = interaction.options.getString("item", true).trim();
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
                    item.reason = interaction.options.getString("reason", true);
                    item.history.push({ at: now, by, action: "retired", note: item.reason });
                    outcome = `Item \`${id}\` retired.`;
                    return true;
                }
                return false;
            });
        }
        await answerEphemeral(interaction, outcome);
    }
}

/** The charter, edited by a maintainer (§5.5.3). */
export class GuideCharterModal implements Modal<void> {
    readonly customId = bare("gd-charter");
    getID() { return this.customId.id; }
    getBuilder(charter: string): ModalBuilder {
        const text = new TextInputBuilder().setCustomId("charter").setStyle(TextInputStyle.Paragraph).setMaxLength(4000).setValue(charter.slice(0, 4000)).setRequired(true);
        return new ModalBuilder().setCustomId(this.customId.write()).setTitle("Guide charter").addLabelComponents(new LabelBuilder().setLabel("What belongs in this archive's guides").setTextInputComponent(text));
    }
    async execute(holder: GuildHolder, interaction: ModalSubmitInteraction): Promise<void> {
        if (!isGuideMaintainer(interaction, holder)) {
            await answerEphemeral(interaction, "Only the archive's editors and guide maintainers change the charter.");
            return;
        }
        const charter = interaction.fields.getTextInputValue("charter").trim();
        await interaction.deferReply({ flags: 64 });
        await changeGuides(holder, "charter changed", files => { files.charter = charter; return true; });
        await answerEphemeral(interaction, "Charter saved.");
    }
}
