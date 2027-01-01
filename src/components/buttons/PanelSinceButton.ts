import { changeLine, lastReviewChange } from "../../review/ReviewChange.js";
import { MAX_DESCRIPTION, splitText } from "../../review/MessagePacking.js";
import { clip } from "../../ui/Design.js";
import { ButtonBuilder, ButtonInteraction, ButtonStyle, EmbedBuilder, MessageFlags } from "discord.js";
import type { GuildHolder } from "../../GuildHolder.js";
import type { Button } from "../../interface/Button.js";
import { SubmissionConfigs } from "../../submissions/SubmissionConfigs.js";
import { detailVisit, newFindings } from "../../review/EditorCatchUp.js";
import { feedbackFor } from "../../agent/FeedbackAccess.js";
import { isFeatureOn } from "../../features/Features.js";
import { PanelIds } from "../../submissions/sections/PanelIds.js";
import { PANEL_COLOR, panelSubmission, sendEmbeds } from "../../submissions/sections/PanelViews.js";

/** The most lines in one list of the brief. */
const LISTED = 10;

/** A private catch-up on the latest draft, posted files and feedback. No old text is required. */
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
        const visit = detailVisit(submission, interaction.user.id);
        const previous = visit.previous;
        if (!previous) {
            await interaction.reply({
                content: "This is your first recorded visit. Use **View post** to read the draft. Next time, this will show changes to the draft, files and feedback.",
                flags: MessageFlags.Ephemeral,
                allowedMentions: { parse: [] },
            });
            await visit.delivered();
            return;
        }
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        const since = previous.at;
        const sections: string[] = [`Since you last looked <t:${Math.floor(since / 1000)}:R>:`];

        const current = await submission.getRevisionsManager().getDraft();
        if (current && previous.revisionId !== current.id) {
            const change = previous.revisionId ? "The draft changed" : "The first draft is ready";
            const when = `<t:${Math.floor(current.timestamp / 1000)}:R>`;
            const who = current.by ? ` by <@${current.by}>` : "";
            const summary = current.summary ? `\nLast edit${who} · ${clip(current.summary.replaceAll("\n", " "), 200)}` : "";
            sections.push(`**${change}** · ${when}${summary}\nUse **View post** to read it.`);
        }

        const latest = lastReviewChange(submission);
        if (latest && latest.at > since && (latest.subject !== "Draft" || !current || current.id === previous.revisionId)) {
            const link = latest.messageId && /^\d{15,20}$/.test(latest.messageId)
                ? `[Latest change](<https://discord.com/channels/${guildHolder.getGuildId()}/${submission.getId()}/${latest.messageId}>)`
                : "**Latest change**";
            sections.push(`${link} · <t:${Math.floor(latest.at / 1000)}:R>\n${changeLine(latest)}`);
        }

        // Files posted in the thread since then.
        const files = isFeatureOn(guildHolder, "fileCandidates")
            ? config.getConfig(SubmissionConfigs.CANDIDATES).filter(candidate => candidate.at > since) : [];
        if (files.length > 0) {
            const lines = files.slice(0, LISTED).map(file => `- ${file.name} · ${file.authorName} · <t:${Math.floor(file.at / 1000)}:R>${file.state === "open" ? "" : ` · ${file.state}`}`);
            if (files.length > LISTED) lines.push(`- and ${files.length - LISTED} more`);
            sections.push(`**Files posted (${files.length})**\n${lines.join("\n")}`);
        }

        // Feedback opened or resolved since then.
        const feedback = feedbackFor(submission);
        const opened = feedback.filter(item => item.at > since);
        const resolved = feedback.filter(item => item.at <= since && item.resolvedAt !== undefined && item.resolvedAt > since);
        if (opened.length > 0 || resolved.length > 0) {
            const lines = [
                ...opened.slice(0, LISTED).map(item => `- new ${item.kind === "question" ? "question" : "feedback"} from <@${item.authorId}>: ${clip(item.text, 150)}${item.state === "open" ? "" : ` (${item.state})`}`),
                ...resolved.slice(0, LISTED).map(item => `- ${item.state}: ${clip(item.text, 150)}`),
            ];
            sections.push(`**Feedback**\n${lines.join("\n")}`);
        }

        const findings = newFindings(submission, since);
        if (findings) sections.push(findings);
        if (sections.length === 1) {
            sections.push("Nothing has changed.");
        }
        const embeds = splitText(sections.join("\n\n"), MAX_DESCRIPTION).map((text, index) =>
            new EmbedBuilder().setColor(PANEL_COLOR).setTitle(index ? "Since you looked · continued" : "Since you looked").setDescription(text));
        await sendEmbeds(interaction, embeds);
        await visit.delivered();
    }
}
