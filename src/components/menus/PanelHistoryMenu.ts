import { type AnySelectMenuInteraction, StringSelectMenuBuilder } from "discord.js";
import type { GuildHolder } from "../../GuildHolder.js";
import type { Menu } from "../../interface/Menu.js";
import { PanelIds } from "../../submissions/sections/PanelIds.js";
import { currentDraftLink } from "../../submissions/sections/PanelViews.js";

/** Only for an old menu left open in Discord. Ignore the selected id. */
export class PanelHistoryMenu implements Menu {
    readonly customId = PanelIds.historyMenu;
    getID() { return this.customId.id; }

    getBuilder(): StringSelectMenuBuilder {
        return new StringSelectMenuBuilder().setCustomId(this.customId.write()).setDisabled(true)
            .setPlaceholder("Use View post").addOptions({ label: "Current draft", value: "draft" });
    }

    async execute(holder: GuildHolder, interaction: AnySelectMenuInteraction): Promise<void> {
        await currentDraftLink(holder, interaction);
    }
}
