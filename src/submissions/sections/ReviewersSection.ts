import { GuildConfigs } from "../../config/GuildConfigs.js";
import { getAuthorsString } from "../../utils/AuthorUtils.js";
import { registerPanelSection } from "../PanelSections.js";
import { SubmissionConfigs } from "../SubmissionConfigs.js";
import { countedEndorsers } from "../SubmissionRules.js";

/**
 * The panel's reviewers line (plan §11.3 G): endorsements given and needed, each endorser with when they last looked
 * and whether the post has changed since (the current revision is not the one they saw).
 */
registerPanelSection({
    id: "reviewers",
    order: 30,
    async render(submission) {
        const config = submission.getConfigManager();
        const required = submission.areEndorsersRequired() ? submission.getRequiredEndorsementsCount() : 0;
        const endorsers = config.getConfig(SubmissionConfigs.ENDORSERS);
        if (required === 0 && endorsers.length === 0) return null;
        const counted = countedEndorsers(endorsers, config.getConfig(SubmissionConfigs.AUTHORS), submission.getGuildHolder().getConfigManager().getConfig(GuildConfigs.SELF_ENDORSEMENT_DISALLOWED));
        const looked = config.getConfig(SubmissionConfigs.LAST_LOOKED);
        const current = submission.getRevisionsManager().getCurrentRevision()?.id ?? null;
        const people = endorsers.map(endorser => {
            const name = getAuthorsString([endorser]);
            const look = looked[endorser.id];
            if (!look) return name;
            const changed = current !== null && look.revisionId !== current;
            return `${name} looked <t:${Math.floor(look.at / 1000)}:R>${changed ? " (changed since)" : ""}`;
        });
        const tally = required > 0 ? `${counted.length}/${required}` : `${counted.length}`;
        return { lines: [`Reviewers: ${tally}${people.length > 0 ? ` · ${people.join(" · ")}` : ""}`] };
    },
});
