import { CustomIds } from "../CustomIds.js";
import { LegacyDraftButton } from "./PanelHistoryButton.js";

export class MakeRevisionCurrentButton extends LegacyDraftButton<void> {
    constructor() { super(CustomIds.makeRevisionCurrentButton); }
}
