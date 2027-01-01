import { PanelIds } from "../../submissions/sections/PanelIds.js";
import { LegacyDraftButton } from "./PanelHistoryButton.js";

export class PanelRestoreButton extends LegacyDraftButton<string> {
    constructor() { super(PanelIds.restoreButton); }
}
