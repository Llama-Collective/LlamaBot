import { CandidatesListButton } from "../../candidates/CandidateComponents.js";
import { candidatesLine, openCandidates, revisionBefore } from "../../candidates/CandidateRules.js";
import { isFeatureOn } from "../../features/Features.js";
import { registerPanelSection } from "../PanelSections.js";
import { SubmissionConfigs } from "../SubmissionConfigs.js";

/**
 * The panel's posted-files section (fileCandidates, plan §11.6.3 step 3): "2 files posted since rev 3 · Bob:
 * sorter_v4.litematic (suggestion) · …" and a Posted files (n) button that opens the list. Nothing when no file waits.
 */
registerPanelSection({
    id: "candidates",
    order: 50,
    async render(submission) {
        if (!isFeatureOn(submission.getGuildHolder(), "fileCandidates")) return null;
        const open = openCandidates(submission.getConfigManager().getConfig(SubmissionConfigs.CANDIDATES) ?? []);
        if (open.length === 0) return null;
        const oldest = open[open.length - 1];
        const revisionIds = submission.getRevisionsManager().getRevisionsList().map(ref => ref.id);
        return {
            lines: [candidatesLine(open, revisionBefore(revisionIds, oldest.messageId))],
            buttons: [new CandidatesListButton().getBuilder(open.length)],
        };
    },
});
