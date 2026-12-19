import { EmbedBuilder, MessageFlags, type ActionRowBuilder, type MessageActionRowComponentBuilder, type RepliableInteraction } from "discord.js";
import type { GuildHolder } from "../../GuildHolder.js";
import { isFeatureOn } from "../../features/Features.js";
import { answerEphemeral } from "../../interaction/Reply.js";
import { withSubmission } from "../../interaction/SubmissionGuard.js";
import { embedChars, packBySize } from "../../review/MessagePacking.js";
import type { Submission } from "../Submission.js";

/**
 * What the panel's own buttons and menus share (plan §11.3 A, B, I): the check that the archive has the panel, the
 * draft link for older controls and private messages sized for Discord.
 */

export const NOT_AVAILABLE = "This is not available in this archive.";

/** The panel's colour. */
export const PANEL_COLOR = "#0099ff";

/**
 * The submission whose thread the interaction came from, when the archive has the panel on; otherwise answers the
 * person privately and gives null. A panel button sent before the archive turned `panel` off still reaches here.
 */
export async function panelSubmission(guildHolder: GuildHolder, interaction: RepliableInteraction): Promise<Submission | null> {
    if (!isFeatureOn(guildHolder, "panel")) {
        await answerEphemeral(interaction, NOT_AVAILABLE);
        return null;
    }
    return withSubmission(guildHolder, interaction, null);
}

/** Old Discord messages outlive the feature that created them. They can point at the draft, never replace it. */
export async function currentDraftLink(holder: GuildHolder, interaction: RepliableInteraction): Promise<void> {
    const submission = await withSubmission(holder, interaction, null);
    if (!submission) return;
    const draft = await submission.getRevisionsManager().getDraft();
    const first = draft?.messageIds[0];
    const link = first ? `[Open the current draft](https://discord.com/channels/${holder.getGuildId()}/${submission.getId()}/${first})`
        : "Use View post in the submission panel to see the draft when available.";
    await answerEphemeral(interaction, `This control has been retired. ${link}`);
}

/**
 * Sends embeds privately to the person who acted, split across messages to respect Discord's 10 embeds and 6,000
 * characters per message; the components go on the last message. Answers a deferred interaction by editing its reply.
 */
export async function sendEmbeds(
    interaction: RepliableInteraction,
    embeds: readonly EmbedBuilder[],
    components: ActionRowBuilder<MessageActionRowComponentBuilder>[] = [],
): Promise<void> {
    const groups = packBySize(embeds.map(embed => embedChars(embed.data)));
    if (groups.length === 0) groups.push([]);
    for (let index = 0; index < groups.length; index++) {
        const options = {
            embeds: groups[index].map(i => embeds[i]),
            components: index === groups.length - 1 ? components : [],
            allowedMentions: { parse: [] },
        };
        if (index === 0 && interaction.deferred && !interaction.replied) {
            await interaction.editReply(options);
        } else if (index === 0 && !interaction.deferred && !interaction.replied) {
            await interaction.reply({ ...options, flags: MessageFlags.Ephemeral });
        } else {
            await interaction.followUp({ ...options, flags: MessageFlags.Ephemeral });
        }
    }
}
