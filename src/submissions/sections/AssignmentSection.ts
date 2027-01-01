import { lastReviewChange } from "../../review/ReviewChange.js";
import { ButtonBuilder, ButtonStyle } from "discord.js";
import { bare } from "../../components/CustomIds.js";
import { isFeatureOn } from "../../features/Features.js";
import { assignmentLine, assignmentView } from "../../review/AssignmentRules.js";
import { registerPanelSection } from "../PanelSections.js";
import { SubmissionConfigs } from "../SubmissionConfigs.js";
import { isOpenStatus } from "../SubmissionRules.js";

export const editorButtonId = bare("review-editor");

export function editorButton() {
    return new ButtonBuilder().setCustomId(editorButtonId.write()).setLabel("Editor").setStyle(ButtonStyle.Secondary);
}

registerPanelSection({
    id: "assignment", order: 15,
    async render(submission) {
        const config = submission.getConfigManager();
        const editor = config.getConfig(SubmissionConfigs.ASSIGNED_EDITOR);
        if (!isFeatureOn(submission.getGuildHolder(), "editorAssignments")) {
            return editor ? { lines: [`Editor: <@${editor}>`] } : null;
        }
        if (!isOpenStatus(config.getConfig(SubmissionConfigs.STATUS))) return null;
        const revision = submission.getRevisionsManager().getCurrentRevision()?.id ?? null;
        if (!revision && !editor) return null;
        const view = assignmentView(editor, config.getConfig(SubmissionConfigs.EDITOR_HISTORY), config.getConfig(SubmissionConfigs.LAST_LOOKED), revision, lastReviewChange(submission)?.at);
        return {
            lines: [assignmentLine(view)],
            buttons: [editorButton()],
        };
    },
});
