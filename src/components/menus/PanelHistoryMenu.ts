import { ActionRowBuilder, AnySelectMenuInteraction, ButtonBuilder, ButtonStyle, EmbedBuilder, MessageFlags, StringSelectMenuBuilder, type MessageActionRowComponentBuilder } from "discord.js";
import type { GuildHolder } from "../../GuildHolder.js";
import type { Menu } from "../../interface/Menu.js";
import { answerEphemeral } from "../../interaction/Reply.js";
import { canEditSubmission } from "../../permissions/Permissions.js";
import { recordLook } from "../../submissions/sections/LastLooked.js";
import { PanelIds } from "../../submissions/sections/PanelIds.js";
import { historyLine, PANEL_COLOR, panelSubmission, revisionNumberOf, revisionText, sendEmbeds, textEmbeds } from "../../submissions/sections/PanelViews.js";

/**
 * History's menu (plan §11.3 A, flag `panel`): opens one revision privately, its text with Diff against its parent or
 * the current revision, and Restore for people who may edit the post.
 */
export class PanelHistoryMenu implements Menu {
    readonly customId = PanelIds.historyMenu;

    getID(): string {
        return this.customId.id;
    }

    getBuilder(): StringSelectMenuBuilder {
        return new StringSelectMenuBuilder().setCustomId(this.customId.write()).setPlaceholder("Open a revision");
    }

    async execute(guildHolder: GuildHolder, interaction: AnySelectMenuInteraction): Promise<void> {
        const submission = await panelSubmission(guildHolder, interaction);
        if (!submission) return;
        recordLook(submission, interaction.user.id);
        const revisionId = interaction.values[0];
        const revisions = submission.getRevisionsManager();
        const ref = revisions.getRevisionsList().find(r => r.id === revisionId);
        const revision = ref ? await revisions.getRevisionById(revisionId) : null;
        if (!ref || !revision) {
            await answerEphemeral(interaction, "That revision could not be found.");
            return;
        }
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        const number = revisionNumberOf(submission, revisionId);
        // Who, when and why on top (an embed's text renders mentions and times), then the post's text.
        const about = new EmbedBuilder().setColor(PANEL_COLOR).setTitle(`rev ${number}${ref.isCurrent ? " (current)" : ""}`).setDescription(historyLine({ number, ref, revision }));
        const embeds = [about, ...textEmbeds(`rev ${number}: text`, revisionText(submission, revision))];

        const hasParent = revision.parentRevision !== null && revisionNumberOf(submission, revision.parentRevision) > 0;
        const row = new ActionRowBuilder<MessageActionRowComponentBuilder>().addComponents(
            new ButtonBuilder().setCustomId(PanelIds.diffButton.write({ revisionId, against: "parent" })).setLabel("Diff with previous").setStyle(ButtonStyle.Secondary).setDisabled(!hasParent),
            new ButtonBuilder().setCustomId(PanelIds.diffButton.write({ revisionId, against: "current" })).setLabel("Diff with current").setStyle(ButtonStyle.Secondary).setDisabled(ref.isCurrent),
        );
        if (!ref.isCurrent && canEditSubmission(interaction, submission)) {
            row.addComponents(new ButtonBuilder().setCustomId(PanelIds.restoreButton.write(revisionId)).setLabel("Restore").setStyle(ButtonStyle.Primary));
        }
        await sendEmbeds(interaction, embeds, [row]);
    }
}
