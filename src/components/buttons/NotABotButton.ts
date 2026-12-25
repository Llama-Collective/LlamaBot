import { ButtonBuilder, ButtonInteraction, ButtonStyle, Snowflake } from "discord.js";
import { GuildHolder } from "../../GuildHolder.js";
import { Button } from "../../interface/Button.js";
import { CustomIds } from "../CustomIds.js";

export class NotABotButton implements Button {
    readonly customId = CustomIds.notABotButton;

    getID(): string {
        return this.customId.id;
    }

    getBuilder(id: Snowflake): ButtonBuilder {
        return new ButtonBuilder()
            .setCustomId(this.customId.write(id))
            .setLabel('I am not a bot')
            .setStyle(ButtonStyle.Primary);
    }

    async execute(guildHolder: GuildHolder, interaction: ButtonInteraction, userID: Snowflake): Promise<void> {
        await guildHolder.getAntiSpamSystem().handleNotABotVerification(interaction, userID);
    }
}
