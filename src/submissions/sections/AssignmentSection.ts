import { registerPanelSection } from "../PanelSections.js";
import { SubmissionConfigs } from "../SubmissionConfigs.js";

/**
 * The panel's line for the editor picked by rotation (plan §11.3 D, quietBot): "Editor: @them", where the thread used
 * to get a ping. They are told by DM (SubmissionNotifications.assignQuietly). Shown only where `panel` is on, like
 * every section; with quietBot off the editor is never stored, so nothing shows.
 */
registerPanelSection({
    id: "assignment",
    order: 80,
    async render(submission) {
        const editor = submission.getConfigManager().getConfig(SubmissionConfigs.ASSIGNED_EDITOR);
        return editor ? { lines: [`Editor: <@${editor}>`] } : null;
    },
});
