import { Notifier } from "../notify/Notifier.js";
import { MessageFlags, type ButtonInteraction, type ChatInputCommandInteraction, type ModalSubmitInteraction } from "discord.js";
import { changeFacts } from "../announce/AnnouncementDraft.js";
import { hasTesting } from "../announce/PublishSession.js";
import { answerEphemeral } from "./Reply.js";
import type { SessionDecision } from "../crea/CreaPublish.js";
import type { CopyResult } from "../crea/CreaPublishing.js";
import { isFeatureOn } from "../features/Features.js";
import { publishedAnnouncement, type PublishCommitMessage } from "../submissions/Publish.js";
import type { Submission } from "../submissions/Submission.js";
import { SubmissionConfigs } from "../submissions/SubmissionConfigs.js";
import { truncateStringWithEllipsis } from "../utils/StringUtils.js";

type PublishInteraction = ButtonInteraction | ChatInputCommandInteraction | ModalSubmitInteraction;
const sessionStatus: Record<CopyResult, string> = {
    linked: "The Crea session is on GitHub and linked under Testing.",
    published: "The Crea session is on GitHub. I couldn’t add the link to the Discord post.",
    unavailable: "I couldn’t finish the Crea export. Review the saved session with /crea publish to retry.",
    unpublished: "The Crea copy was committed locally. The GitHub push needs to be retried.",
    cancelled: "The Crea export was cancelled.",
};
type PublishOptions = {
    details?: PublishCommitMessage; silent?: boolean; refresh?: boolean; reprocessImages?: boolean;
    /** Manual forms include an edit id. A generated announcement includes the full basis. */
    basis?: string;
    /** A private staff interaction can originate outside the target submission. */
    staffRequest?: boolean;
    session?: SessionDecision;
};

/** Shared by the first publish, a changelog modal, and /editorpowers publish. The caller holds the submission queue. */
export async function publishFromInteraction(submission: Submission, interaction: PublishInteraction, options: PublishOptions = {}): Promise<boolean> {
    const holder = submission.getGuildHolder();
    if (!options.session && hasTesting(submission)) {
        await answerEphemeral(interaction, "Open Publish again to review the saved Crea session before publishing.");
        return false;
    }
    const { details, silent = false, refresh = false, reprocessImages = false, basis } = options;
    const manual = basis?.startsWith("edit-");
    const manager = submission.getRevisionsManager();
    const expected = manual ? basis?.slice(5) : manager.getCurrentRevision()?.id;
    const quiet = isFeatureOn(holder, "quietBot");
    const actor = interaction.user.id;
    const allowedMentions = { parse: [] as never[], users: quiet ? [] : [actor] };
    const start = quiet ? "Publishing…" : `<@${actor}> initiated publishing!`;
    let exporting: Promise<CopyResult> | undefined;
    if (options.staffRequest) await interaction.editReply({ content: "Publishing…", embeds: [], components: [], allowedMentions });
    else await interaction.reply({ content: start, allowedMentions, ...(quiet ? { flags: MessageFlags.Ephemeral } : {}) });
    try {
        const stale = basis && !manual && (!isFeatureOn(holder, "aiAnnouncements") || (await changeFacts(submission)).basis !== basis);
        if (stale || manager.isUpdating || expected !== manager.getCurrentRevision()?.id) {
            await interaction.editReply({ content: "The submission changed. Open Publish again to review the latest announcement.", allowedMentions });
            return false;
        }
        const publication = await submission.publish(silent, refresh, reprocessImages, details, async status => {
            // Losing a progress message should never interrupt the archive transaction.
            await interaction.editReply({ content: `${start}\nStatus: ${status}`, allowedMentions }).catch(() => {});
        }, options.session);
        exporting = publication?.exporting;
    } catch (error) {
        console.error("Publication failed:", error);
        await interaction.editReply({ content: "Publication could not finish. Check the submission panel and archive before trying again.", allowedMentions });
        return false;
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
        const result = receipt ? `Published. [View the receipt](<${receipt.url}>)` : "Published. I couldn’t post the receipt in the submission thread.";
        const copy = exporting ? "\nExporting the Crea session to GitHub…"
            : options.session && options.session !== "skip" ? "\n" + sessionStatus.unavailable : "";
        await interaction.editReply({ content: result + copy, allowedMentions });
        // Never hold the submission queue while Crea builds the ZIP. Only the editor sees this progress.
        if (exporting) void exporting.then(status => {
            if (Date.now() - interaction.createdTimestamp < 14 * 60_000)
                return interaction.editReply({content: result + "\n" + sessionStatus[status], allowedMentions});
        }).catch(() => {});
    } else if (quiet) await interaction.followUp({ content, allowedMentions });
    else await interaction.editReply({ content, allowedMentions });
    return true;
}
