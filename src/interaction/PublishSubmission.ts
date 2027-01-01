import { Notifier } from "../notify/Notifier.js";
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
    /** A private staff interaction can originate outside the target submission. */
    staffRequest?: boolean;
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
    if (options.staffRequest) await interaction.editReply({ content: "Publishing…", allowedMentions });
    else await interaction.reply({ content: start, allowedMentions, ...(quiet ? { flags: MessageFlags.Ephemeral } : {}) });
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
    if (quiet && !options.staffRequest) await interaction.deleteReply().catch(() => {});
    const config = submission.getConfigManager();
    const url = config.getConfig(SubmissionConfigs.POST)?.threadURL;
    const locked = config.getConfig(SubmissionConfigs.IS_LOCKED);
    // Even a git-only update has one public receipt in the submission thread. Quiet archives suppress the mention.
    const content = truncateStringWithEllipsis(publishedAnnouncement(actor, silent, url, locked, details ?? {}), 2000);
    if (options.staffRequest) {
        const thread = await submission.getSubmissionChannel();
        const receipt = thread && await Notifier.send("activity", thread, { content, allowedMentions }).catch(() => null);
        await interaction.editReply({ content: receipt ? `Published. [View the receipt](<${receipt.url}>)` : "Published. I couldn’t post the receipt in the submission thread.", allowedMentions });
    } else if (quiet) await interaction.followUp({ content, allowedMentions });
    else await interaction.editReply({ content, allowedMentions });
}
