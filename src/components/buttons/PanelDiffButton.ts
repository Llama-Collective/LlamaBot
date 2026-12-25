import { PanelIds, type PanelDiffArgs } from "../../submissions/sections/PanelIds.js";
import { LegacyDraftButton } from "./PanelHistoryButton.js";

export class PanelDiffButton extends LegacyDraftButton<PanelDiffArgs> {
    constructor() { super(PanelIds.diffButton); }
}
