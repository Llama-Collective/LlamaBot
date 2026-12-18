import { ActionRowBuilder, ButtonBuilder, ButtonInteraction, ButtonStyle, EmbedBuilder, MessageFlags, StringSelectMenuBuilder, StringSelectMenuOptionBuilder, type MessageActionRowComponentBuilder } from "discord.js";
import type { GuildHolder } from "../../GuildHolder.js";
import type { Button } from "../../interface/Button.js";
import { answerEphemeral } from "../../interaction/Reply.js";
import { recordLook } from "../../submissions/sections/LastLooked.js";
import { PanelIds } from "../../submissions/sections/PanelIds.js";
import { historyLine, isEarlierRevision, loadHistory, PANEL_COLOR, panelSubmission, sendEmbeds, type HistoryEntry } from "../../submissions/sections/PanelViews.js";

/** The most revisions listed (a select menu holds 25 options). */
const LISTED = 25;

/**
 * "History" (plan §11.3 A, flag `panel`): the revisions newest first, with who made each, when and why, and a menu
 * to open one (its text, Diff and Restore). Replaces the "Make revision current" buttons on old drafts.
 */
export class PanelHistoryButton implements Button {
    readonly customId = PanelIds.historyButton;

    getID(): string {
        return this.customId.id;
    }

    getBuilder(): ButtonBuilder {
        return new ButtonBuilder().setCustomId(this.customId.write()).setLabel("History").setStyle(ButtonStyle.Secondary);
    }

    async execute(guildHolder: GuildHolder, interaction: ButtonInteraction): Promise<void> {
        const submission = await panelSubmission(guildHolder, interaction);
        if (!submission) return;
        recordLook(submission, interaction.user.id);
        const total = submission.getRevisionsManager().getRevisionsList().length;
        if (total === 0) {
            await answerEphemeral(interaction, "This submission has no revisions yet.");
            return;
        }
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        const entries = await loadHistory(submission, LISTED);

        let description = "";
        for (const entry of entries) {
            const line = historyLine(entry);
            if (description.length + line.length + 1 > 4000) break;
            description += `${line}\n`;
        }
        if (total > entries.length) description += `\n${total - entries.length} older revision${total - entries.length === 1 ? "" : "s"} not listed.`;
        const embed = new EmbedBuilder().setColor(PANEL_COLOR).setTitle("History").setDescription(description);

        const menu = new StringSelectMenuBuilder()
            .setCustomId(PanelIds.historyMenu.write())
            .setPlaceholder("Open a revision")
            .setMinValues(1)
            .setMaxValues(1)
            .addOptions(entries.map(entry => PanelHistoryButton.option(entry)));
        await sendEmbeds(interaction, [embed], [new ActionRowBuilder<MessageActionRowComponentBuilder>().addComponents(menu)]);
    }

    private static option(entry: HistoryEntry): StringSelectMenuOptionBuilder {
        const revision = entry.revision;
        const label = `rev ${entry.number}${entry.ref.isCurrent ? " (current)" : ""}`;
        const when = revision ? `${new Date(revision.timestamp).toISOString().slice(0, 16).replace("T", " ")} UTC` : "";
        const what = !revision ? "could not be read"
            : isEarlierRevision(revision) ? "earlier revision"
            : (revision.summary?.trim().replaceAll("\n", " ") || "no summary");
        const description = [when, what].filter(Boolean).join(" · ");
        return new StringSelectMenuOptionBuilder().setLabel(label).setValue(entry.ref.id).setDescription(description.slice(0, 100));
    }
}
