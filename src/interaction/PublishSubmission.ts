import { MessageFlags, type ButtonInteraction, type ChatInputCommandInteraction, type ModalSubmitInteraction } from "discord.js";
import { changeFacts } from "../announce/AnnouncementDraft.js";
import { isFeatureOn } from "../features/Features.js";
import { publishedAnnouncement, type PublishCommitMessage } from "../submissions/Publish.js";
import type { Submission } from "../submissions/Submission.js";
import { SubmissionConfigs } from "../submissions/SubmissionConfigs.js";
import { truncateStringWithEllipsis } from "../utils/StringUtils.js";

type PublishInteraction = ButtonInteraction | ChatInputCommandInteraction | ModalSubmitInteraction;
type PublishOptions = {
    details?: PublishCommitMessage; silent?: boolean; refresh?: boolean; reprocessImages?: boolean;
    /** Manual forms include an edit id. A generated announcement includes the full basis. */
    basis?: string;
};

/** Shared by the first publish, a changelog modal, and /editorpowers publish. The caller holds the submission queue. */
export async function publishFromInteraction(submission: Submission, interaction: PublishInteraction, options: PublishOptions = {}): Promise<void> {
    const holder = submission.getGuildHolder();
    const { details, silent = false, refresh = false, reprocessImages = false, basis } = options;
    const manual = basis?.startsWith("edit-");
    const manager = submission.getRevisionsManager();
    const expected = manual ? basis?.slice(5) : manager.getCurrentRevision()?.id;
    const quiet = isFeatureOn(holder, "quietBot");
    const actor = interaction.user.id;
    const allowedMentions = { parse: [] as never[], users: quiet ? [] : [actor] };
    const start = quiet ? "Publishing…" : `<@${actor}> initiated publishing!`;
    await interaction.reply({ content: start, allowedMentions, ...(quiet ? { flags: MessageFlags.Ephemeral } : {}) });
    try {
        const stale = basis && !manual && (!isFeatureOn(holder, "aiAnnouncements") || (await changeFacts(submission)).basis !== basis);
        if (stale || manager.isUpdating || expected !== manager.getCurrentRevision()?.id) {
            await interaction.editReply({ content: "The submission changed. Open Publish again to review the latest announcement.", allowedMentions });
            return;
        }
        await submission.publish(silent, refresh, reprocessImages, details, async status => {
            // Losing a progress message should never interrupt the archive transaction.
            await interaction.editReply({ content: `${start}\nStatus: ${status}`, allowedMentions }).catch(() => {});
        });
    } catch (error) {
        console.error("Publication failed:", error);
        await interaction.editReply({ content: "Publication could not finish. Check the submission panel and archive before trying again.", allowedMentions });
        return;
    }
    await interaction.deleteReply().catch(() => {});
    const config = submission.getConfigManager();
    const url = config.getConfig(SubmissionConfigs.POST)?.threadURL;
    const locked = config.getConfig(SubmissionConfigs.IS_LOCKED);
    // Even a git-only update has one public receipt in the submission thread. Quiet archives suppress the mention.
    await interaction.followUp({
        content: truncateStringWithEllipsis(publishedAnnouncement(actor, silent, url, locked, details ?? {}), 2000),
        allowedMentions,
    });
}
