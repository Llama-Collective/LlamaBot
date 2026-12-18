import { ButtonBuilder, ButtonInteraction, ButtonStyle, MessageFlags } from "discord.js";
import type { GuildHolder } from "../../GuildHolder.js";
import type { Button } from "../../interface/Button.js";
import { answerEphemeral } from "../../interaction/Reply.js";
import { recordLook } from "../../submissions/sections/LastLooked.js";
import { PanelIds, type PanelDiffArgs } from "../../submissions/sections/PanelIds.js";
import { diffEmbed, panelSubmission, revisionNumberOf, revisionText, sendEmbeds } from "../../submissions/sections/PanelViews.js";

/**
 * A revision's Diff (plan §11.3 A, flag `panel`): its text against the revision it was made from, or the current
 * revision against it (what restoring it would change back), as a line diff of the Markdown.
 */
export class PanelDiffButton implements Button<PanelDiffArgs> {
    readonly customId = PanelIds.diffButton;

    getID(): string {
        return this.customId.id;
    }

    getBuilder(args: PanelDiffArgs): ButtonBuilder {
        return new ButtonBuilder().setCustomId(this.customId.write(args)).setLabel(args.against === "parent" ? "Diff with previous" : "Diff with current").setStyle(ButtonStyle.Secondary);
    }

    async execute(guildHolder: GuildHolder, interaction: ButtonInteraction, args: PanelDiffArgs): Promise<void> {
        const submission = await panelSubmission(guildHolder, interaction);
        if (!submission) return;
        recordLook(submission, interaction.user.id);
        const revisions = submission.getRevisionsManager();
        const revision = await revisions.getRevisionById(args.revisionId);
        const otherId = args.against === "parent" ? revision?.parentRevision ?? null : revisions.getCurrentRevision()?.id ?? null;
        const other = otherId ? await revisions.getRevisionById(otherId) : null;
        if (!revision || !otherId || !other) {
            await answerEphemeral(interaction, args.against === "parent" ? "This revision has no earlier one to compare with." : "There is no current revision to compare with.");
            return;
        }
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        const number = revisionNumberOf(submission, revision.id);
        const otherNumber = revisionNumberOf(submission, otherId);
        // Always older text first: the parent before this one; this one before the current.
        const embed = args.against === "parent"
            ? diffEmbed(`rev ${otherNumber} → rev ${number}`, revisionText(submission, other), revisionText(submission, revision))
            : diffEmbed(`rev ${number} → rev ${otherNumber} (current)`, revisionText(submission, revision), revisionText(submission, other));
        await sendEmbeds(interaction, [embed]);
    }
}
