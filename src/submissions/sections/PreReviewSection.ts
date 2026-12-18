import { ButtonBuilder, ButtonStyle } from "discord.js";
import { PreReviewIds } from "../../agent/PreReviewRules.js";
import { isFeatureOn } from "../../features/Features.js";
import { registerPanelSection } from "../PanelSections.js";
import { revisionNumber } from "../RevisionPosting.js";
import { SubmissionConfigs } from "../SubmissionConfigs.js";

/**
 * The panel's pre-review section (submissionAgent, plan §11.5 item 3): what the agent found in the current draft, at
 * most three findings named, and a Pre-review button for the whole list (src/agent/PreReviewView.ts). It says which
 * revision it read, so a stale review reads as one. Nothing before the first review.
 */

const NAMED = 3;

registerPanelSection({
    id: "prereview",
    order: 45,
    async render(submission) {
        if (!isFeatureOn(submission.getGuildHolder(), "submissionAgent")) return null;
        const agent = submission.getConfigManager().getConfig(SubmissionConfigs.AGENT);
        if (!agent?.reviewedRevisionId || !agent.review) return null;
        const number = revisionNumber(submission, agent.reviewedRevisionId);
        const of = number > 0 ? `rev ${number}` : "an earlier draft";
        if (agent.review.length === 0) return { lines: [`AI pre-review of ${of}: nothing found`] };
        const lines = [`AI pre-review of ${of}:`, ...agent.review.slice(0, NAMED).map(line => `• ${line}`)];
        if (agent.review.length > NAMED) lines.push(`and ${agent.review.length - NAMED} more`);
        const button = new ButtonBuilder().setCustomId(PreReviewIds.show.write()).setLabel("Pre-review").setStyle(ButtonStyle.Secondary);
        return { lines, buttons: [button] };
    },
});
