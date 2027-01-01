import { button } from "../../ui/Design.js";
import { registerPanelSection } from "../PanelSections.js";
import { PanelIds } from "./PanelIds.js";

/** Reading tools are available to everyone. More adds editing tools according to the current access. */
registerPanelSection({
    id: "panel-actions",
    order: 20,
    async render(submission) {
        const buttons = [button(PanelIds.sinceButton.write(), "Since you looked")];
        if (submission.getRevisionsManager().getCurrentRevision()) {
            buttons.unshift(button(PanelIds.viewButton.write(), "View post"));
        }
        return { buttons };
    },
});
