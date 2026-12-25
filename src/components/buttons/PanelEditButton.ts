import { ButtonBuilder, ButtonInteraction, ButtonStyle, MessageFlags } from "discord.js";
import type { GuildHolder } from "../../GuildHolder.js";
import type { Button } from "../../interface/Button.js";
import { answerEphemeral } from "../../interaction/Reply.js";
import { incidentalLook } from "../../submissions/sections/LastLooked.js";
import { PanelIds } from "../../submissions/sections/PanelIds.js";
import { panelSubmission } from "../../submissions/sections/PanelViews.js";
import { PanelEditMenu } from "../menus/PanelEditMenu.js";

/** Opens the draft directly on the first click. */
export class PanelTextButton implements Button<void> {
    readonly customId = PanelIds.editText;

    getID() {
        return this.customId.id;
    }

    getBuilder() {
        return new ButtonBuilder().setCustomId(this.customId.write()).setLabel("Edit text").setStyle(ButtonStyle.Primary);
    }

    execute(holder: GuildHolder, interaction: ButtonInteraction) {
        return PanelEditMenu.editText(holder, interaction);
    }
}

/** Kept for Post tools messages sent before the direct edit buttons. */
export class PanelEditButton implements Button {
    readonly customId = PanelIds.editButton;

    getID(): string {
        return this.customId.id;
    }

    getBuilder(): ButtonBuilder {
        return new ButtonBuilder().setCustomId(this.customId.write()).setLabel("Edit post ▾").setStyle(ButtonStyle.Secondary);
    }

    async execute(guildHolder: GuildHolder, interaction: ButtonInteraction): Promise<void> {
        const submission = await panelSubmission(guildHolder, interaction);
        if (!submission) return;
        incidentalLook(submission, interaction.user.id);
        const row = PanelEditMenu.row(guildHolder, interaction, submission);
        if (!row) {
            await answerEphemeral(interaction, "Only the post's authors and the archive's staff can edit it.");
            return;
        }
        await interaction.reply({ content: "Edit post", components: [row], flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } });
    }
}
