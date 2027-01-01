import { CandidatesListButton } from "../../candidates/CandidateComponents.js";
import { openCandidates } from "../../candidates/CandidateRules.js";
import { isFeatureOn } from "../../features/Features.js";
import { registerPanelSection } from "../PanelSections.js";
import { SubmissionConfigs } from "../SubmissionConfigs.js";

/** A second way to reach undecided uploads, even if a prompt was muted or removed. */
registerPanelSection({
    id: "candidates",
    order: 50,
    async render(submission) {
        if (!isFeatureOn(submission.getGuildHolder(), "fileCandidates")) return null;
        const open = openCandidates(submission.getConfigManager().getConfig(SubmissionConfigs.CANDIDATES) ?? []);
        if (open.length === 0) return null;
        return {
            buttons: [new CandidatesListButton().getBuilder(open.length)],
        };
    },
});
