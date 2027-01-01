import { ButtonBuilder, ButtonStyle, type ButtonInteraction } from "discord.js";
import type { GuildHolder } from "../../GuildHolder.js";
import type { Button } from "../../interface/Button.js";
import { PanelIds } from "../../submissions/sections/PanelIds.js";
import { currentDraftLink } from "../../submissions/sections/PanelViews.js";
import type { CustomIdCodec } from "../CustomIds.js";

/** Routes controls already sent to Discord. There is no history or restore operation. */
export class LegacyDraftButton<T> implements Button<T> {
    constructor(readonly customId: CustomIdCodec<T>) {}

    getID() { return this.customId.id; }

    getBuilder(): ButtonBuilder {
        return new ButtonBuilder().setCustomId(PanelIds.viewButton.write()).setLabel("View post").setStyle(ButtonStyle.Secondary);
    }

    async execute(holder: GuildHolder, interaction: ButtonInteraction): Promise<void> {
        await currentDraftLink(holder, interaction);
    }
}

export class PanelHistoryButton extends LegacyDraftButton<void> {
    constructor() { super(PanelIds.historyButton); }
}
