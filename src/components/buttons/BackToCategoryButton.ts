import { ActionRowBuilder, ButtonBuilder, ButtonInteraction, ButtonStyle } from "discord.js";
import { GuildHolder } from "../../GuildHolder.js";
import { Button } from "../../interface/Button.js";
import { canEditSubmission } from "../../utils/Util.js";
import { SetArchiveCategoryMenu } from "../menus/SetArchiveCategoryMenu.js";
import { withSubmission } from "../../interaction/SubmissionGuard.js";
import { CustomIds } from "../CustomIds.js";

export class BackToCategoryButton implements Button {
    readonly customId = CustomIds.backToCategoryButton;

    getID(): string {
        return this.customId.id;
    }

    getBuilder(): ButtonBuilder {
        return new ButtonBuilder()
            .setCustomId(this.customId.write())
            .setLabel('Change category')
            .setStyle(ButtonStyle.Secondary)
    }

    async execute(guildHolder: GuildHolder, interaction: ButtonInteraction): Promise<void> {
        const submission = await withSubmission(guildHolder, interaction, canEditSubmission);
        if (!submission) return;

        const row = new ActionRowBuilder()
            .addComponents(await new SetArchiveCategoryMenu().getBuilder(guildHolder))
        await interaction.update({
            content: `Please select an archive category`,
            components: [row as any]
        })
    }

}
