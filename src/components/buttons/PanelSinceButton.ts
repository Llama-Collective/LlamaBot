import { ButtonBuilder, ButtonInteraction, ButtonStyle, EmbedBuilder, MessageFlags } from "discord.js";
import type { GuildHolder } from "../../GuildHolder.js";
import type { Button } from "../../interface/Button.js";
import { SubmissionConfigs } from "../../submissions/SubmissionConfigs.js";
import { recordLook } from "../../submissions/sections/LastLooked.js";
import { PanelIds } from "../../submissions/sections/PanelIds.js";
import { diffEmbed, historyLine, loadHistory, PANEL_COLOR, panelSubmission, revisionNumberOf, revisionText, sendEmbeds } from "../../submissions/sections/PanelViews.js";

/** The most revisions looked through for what is new. */
const SCANNED = 50;

/** The most lines in one list of the brief. */
const LISTED = 10;

/**
 * "Since you looked" (plan §11.3 I, flag `panel`): the endorsement brief without AI. What changed since this person's
 * last panel visit or message: the revisions made since, the text diff from the revision they last saw to the current
 * one, files posted, and feedback opened or resolved. Then their visit is recorded.
 */
export class PanelSinceButton implements Button {
    readonly customId = PanelIds.sinceButton;

    getID(): string {
        return this.customId.id;
    }

    getBuilder(): ButtonBuilder {
        return new ButtonBuilder().setCustomId(this.customId.write()).setLabel("Since you looked").setStyle(ButtonStyle.Secondary);
    }

    async execute(guildHolder: GuildHolder, interaction: ButtonInteraction): Promise<void> {
        const submission = await panelSubmission(guildHolder, interaction);
        if (!submission) return;
        const config = submission.getConfigManager();
        const previous = config.getConfig(SubmissionConfigs.LAST_LOOKED)[interaction.user.id];
        if (!previous) {
            recordLook(submission, interaction.user.id);
            await interaction.reply({
                content: "There is no earlier visit of yours on record, so there is nothing to compare with yet. **History** lists every revision; from now on this shows what changed since you last looked.",
                flags: MessageFlags.Ephemeral,
                allowedMentions: { parse: [] },
            });
            return;
        }
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        const since = previous.at;
        const sections: string[] = [`Since you last looked <t:${Math.floor(since / 1000)}:R>:`];

        // Revisions made since then, newest first.
        const revisions = (await loadHistory(submission, SCANNED)).filter(entry => entry.revision !== null && entry.revision.timestamp > since);
        if (revisions.length > 0) {
            const lines = revisions.slice(0, LISTED).map(entry => `- ${historyLine(entry)}`);
            if (revisions.length > LISTED) lines.push(`- and ${revisions.length - LISTED} more`);
            sections.push(`**Revisions (${revisions.length})**\n${lines.join("\n")}`);
        }

        // Files posted in the thread since then.
        const files = config.getConfig(SubmissionConfigs.CANDIDATES).filter(candidate => candidate.at > since);
        if (files.length > 0) {
            const lines = files.slice(0, LISTED).map(file => `- ${file.name} · ${file.authorName} · <t:${Math.floor(file.at / 1000)}:R>${file.state === "open" ? "" : ` · ${file.state}`}`);
            if (files.length > LISTED) lines.push(`- and ${files.length - LISTED} more`);
            sections.push(`**Files posted (${files.length})**\n${lines.join("\n")}`);
        }

        // Feedback opened or resolved since then.
        const feedback = config.getConfig(SubmissionConfigs.FEEDBACK);
        const opened = feedback.filter(item => item.at > since);
        const resolved = feedback.filter(item => item.at <= since && item.resolvedAt !== undefined && item.resolvedAt > since);
        if (opened.length > 0 || resolved.length > 0) {
            const lines = [
                ...opened.slice(0, LISTED).map(item => `- new ${item.kind === "question" ? "question" : "feedback"} from <@${item.authorId}>: ${item.text.slice(0, 150)}${item.state === "open" ? "" : ` (${item.state})`}`),
                ...resolved.slice(0, LISTED).map(item => `- ${item.state}: ${item.text.slice(0, 150)}`),
            ];
            sections.push(`**Feedback**\n${lines.join("\n")}`);
        }

        // The text from the revision they saw to the current one.
        const revisionsManager = submission.getRevisionsManager();
        const currentRef = revisionsManager.getCurrentRevision();
        const embeds: EmbedBuilder[] = [];
        if (currentRef && previous.revisionId !== currentRef.id) {
            const current = await revisionsManager.getRevisionById(currentRef.id);
            const seen = previous.revisionId ? await revisionsManager.getRevisionById(previous.revisionId) : null;
            if (current && seen) {
                embeds.push(diffEmbed(
                    `rev ${revisionNumberOf(submission, seen.id)} → rev ${revisionNumberOf(submission, current.id)} (current)`,
                    revisionText(submission, seen),
                    revisionText(submission, current),
                ));
            } else if (current && previous.revisionId === null) {
                sections.push("The first draft was made since then: **View post** shows it.");
            }
        }

        if (sections.length === 1 && embeds.length === 0) {
            sections.push("Nothing has changed.");
        }
        let text = sections.join("\n\n");
        if (text.length > 4096) text = `${text.slice(0, 4095)}…`;
        embeds.unshift(new EmbedBuilder().setColor(PANEL_COLOR).setTitle("Since you looked").setDescription(text));
        await sendEmbeds(interaction, embeds);
        recordLook(submission, interaction.user.id);
    }
}
