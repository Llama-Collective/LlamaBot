import { ButtonBuilder, ButtonStyle } from "discord.js";
import { registerPanelSection } from "../PanelSections.js";
import { PanelIds } from "./PanelIds.js";

/**
 * The panel's own actions (plan §11.3 A, B, I): the same buttons for everyone; each answers privately with what the
 * person who pressed may see and do.
 */
registerPanelSection({
    id: "panel-actions",
    order: 20,
    async render(submission) {
        const hasDraft = submission.getRevisionsManager().getCurrentRevision() !== null;
        const buttons = [new ButtonBuilder().setCustomId(PanelIds.editButton.write()).setLabel("Edit post ▾").setStyle(ButtonStyle.Secondary)];
        if (hasDraft) {
            buttons.push(
                new ButtonBuilder().setCustomId(PanelIds.viewButton.write()).setLabel("View post").setStyle(ButtonStyle.Secondary),
                new ButtonBuilder().setCustomId(PanelIds.historyButton.write()).setLabel("History").setStyle(ButtonStyle.Secondary),
            );
        }
        buttons.push(new ButtonBuilder().setCustomId(PanelIds.sinceButton.write()).setLabel("Since you looked").setStyle(ButtonStyle.Secondary));
        return { buttons };
    },
});
