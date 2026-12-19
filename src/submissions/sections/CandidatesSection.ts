import { CandidatesListButton } from "../../candidates/CandidateComponents.js";
import { candidatesLine, openCandidates } from "../../candidates/CandidateRules.js";
import { isFeatureOn } from "../../features/Features.js";
import { registerPanelSection } from "../PanelSections.js";
import { SubmissionConfigs } from "../SubmissionConfigs.js";

/**
 * The panel's posted-files section (fileCandidates, plan §11.6.3 step 3): "2 files posted in the thread · Bob:
 * sorter_v4.litematic (suggestion) · …" and a Posted files (n) button that opens the list. Nothing when no file waits.
 */
registerPanelSection({
    id: "candidates",
    order: 50,
    async render(submission) {
        if (!isFeatureOn(submission.getGuildHolder(), "fileCandidates")) return null;
        const open = openCandidates(submission.getConfigManager().getConfig(SubmissionConfigs.CANDIDATES) ?? []);
        if (open.length === 0) return null;
        return {
            lines: [candidatesLine(open)],
            buttons: [new CandidatesListButton().getBuilder(open.length)],
        };
    },
});
