import { isFeatureOn } from "../features/Features.js";
import type { Submission } from "../submissions/Submission.js";
import { SubmissionConfigs } from "../submissions/SubmissionConfigs.js";
import { visibleFeedback } from "./FeedbackDisplay.js";

/** The panel, private controls and review queue must agree on which feedback is still active. */
export function feedbackFor(submission: Submission) {
    const holder = submission.getGuildHolder();
    return visibleFeedback(submission.getConfigManager().getConfig(SubmissionConfigs.FEEDBACK),
        isFeatureOn(holder, "submissionAgent"), isFeatureOn(holder, "archiveHealth"), isFeatureOn(holder, "messageMenu"));
}
