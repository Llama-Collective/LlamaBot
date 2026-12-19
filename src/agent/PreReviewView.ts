import { ButtonBuilder, ButtonStyle, type ButtonInteraction } from "discord.js";
import { sendPrivatePage } from "../ui/Design.js";
import { isFeatureOn } from "../features/Features.js";
import type { GuildHolder } from "../GuildHolder.js";
import type { Button } from "../interface/Button.js";
import { answerEphemeral } from "../interaction/Reply.js";
import { withSubmission } from "../interaction/SubmissionGuard.js";
import { SubmissionConfigs } from "../submissions/SubmissionConfigs.js";
import { PreReviewIds } from "./PreReviewRules.js";

/** The whole pre-review of the current draft, shown only to the person who pressed (§11.2 rule 3). */
export class PreReviewButton implements Button<void> {
    readonly customId = PreReviewIds.show;

    getID(): string {
        return this.customId.id;
    }

    getBuilder(): ButtonBuilder {
        return new ButtonBuilder().setCustomId(this.customId.write()).setLabel("Pre-review").setStyle(ButtonStyle.Secondary);
    }

    async execute(guildHolder: GuildHolder, interaction: ButtonInteraction): Promise<void> {
        if (!isFeatureOn(guildHolder, "submissionAgent")) {
            await answerEphemeral(interaction, "The submission agent is not turned on for this archive.");
            return;
        }
        const submission = await withSubmission(guildHolder, interaction, null);
        if (!submission) return;
        const agent = submission.getConfigManager().getConfig(SubmissionConfigs.AGENT);
        if (!agent?.reviewedRevisionId || !agent.review) {
            await answerEphemeral(interaction, "The draft has not been pre-reviewed yet.");
            return;
        }
        const current = submission.getRevisionsManager().getCurrentRevision()?.id === agent.reviewedRevisionId;
        await sendPrivatePage(interaction, {
            title: current ? "AI pre-review" : "Outdated pre-review", tone: current ? "teal" : "waiting",
            description: current ? undefined : "The draft has changed since this review.",
            sections: [{ text: agent.review.map((line, i) => `${i + 1}. ${line}`).join("\n") || "No issues found." }],
            footer: "Editors make the final decision.",
        });
    }
}
