import { ButtonBuilder, ButtonInteraction, ButtonStyle } from "discord.js";
import { GuildHolder } from "../../GuildHolder.js";
import { Button } from "../../interface/Button.js";
import { finishMove } from "../../support/VerifiedMove.js";
import { CustomIds } from "../CustomIds.js";
export class MoveConvoCancelButton implements Button {
    readonly customId = CustomIds.moveConvoCancelButton;

    getID(): string {
        return this.customId.id;
    }

    getBuilder(): ButtonBuilder {
        return new ButtonBuilder()
            .setCustomId(this.customId.write())
            .setLabel('Undo')
            .setStyle(ButtonStyle.Danger);
    }

    async execute(guildHolder: GuildHolder, interaction: ButtonInteraction): Promise<void> {
        await finishMove(guildHolder, interaction, true);
    }
}
