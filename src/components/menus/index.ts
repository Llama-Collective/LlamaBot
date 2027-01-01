import { SetArchiveCategoriesMenu } from "./SetArchiveCategoriesMenu.js";
import { BoardSuggestionMenu } from "../../review/BoardMessage.js";
import { GuideFilterMenu, GuideItemMenu } from "../../guides/GuideBrowser.js";
import { EditorMenu } from "../../review/AssignmentControls.js";
import { BoardSelectReview, BoardSelectEditor } from "../../review/BoardAssignment.js";
import { QueueClaimMenu } from "../../review/QueueClaims.js";
import { HealthFilterMenu, ResolveReportMenu, TidyMenu } from "../../health/HealthReview.js";
import { SetArchiveCategoryMenu } from "./SetArchiveCategoryMenu.js";
import { SetArchiveChannelMenu } from "./SetArchiveChannelMenu.js";
import { SetAttachmentsMenu } from "./SetAttachmentsMenu.js";
import { SetAuthorsMenu } from "./SetAuthorsMenu.js";
import { SetDesignerRoleMenu } from "./SetDesignerRoleMenu.js";
import { SetEditorRolesMenu } from "./SetEditorRolesMenu.js";
import { SetEndorseRolesMenu } from "./SetEndorseRolesMenu.js";
import { SetHelperRoleMenu } from "./SetHelperRoleMenu.js";
import { SetImagesMenu } from "./SetImagesMenu.js";
import { SetTagsMenu } from "./SetTagsMenu.js";
import { GlobalTagSelectMenu } from "./GlobalTagSelectMenu.js";
import { PanelEditMenu } from "./PanelEditMenu.js";
import { PanelHistoryMenu } from "./PanelHistoryMenu.js";
import { candidateMenus } from "../../candidates/CandidateComponents.js";
import { LlamaBotMenuSelect } from "../../commands/LlamaBotMenuCommand.js";

export function getMenus() {
    const Menus = [
        new SetArchiveCategoriesMenu(),
        new BoardSuggestionMenu(),
        new GuideFilterMenu(),
        new GuideItemMenu(),
        new EditorMenu(),
        new BoardSelectReview(),
        new BoardSelectEditor(),
        new QueueClaimMenu(),
        new ResolveReportMenu(),
        new HealthFilterMenu(),
        new TidyMenu(),
        new SetEndorseRolesMenu(),
        new SetEditorRolesMenu(),
        new SetHelperRoleMenu(),
        new SetDesignerRoleMenu(),

        new SetAuthorsMenu(),
        new SetArchiveCategoryMenu(),
        new SetArchiveChannelMenu(),
        new SetTagsMenu(),
        new SetImagesMenu(),
        new SetAttachmentsMenu(),
        new PanelEditMenu(),
        new PanelHistoryMenu(),
        ...candidateMenus(),
        new LlamaBotMenuSelect(),
        new GlobalTagSelectMenu()
    ];
    return Menus;
}
