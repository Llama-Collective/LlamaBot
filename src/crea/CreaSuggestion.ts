import { ActionRowBuilder, ButtonBuilder } from "discord.js";
import { TestWithCreaButton } from "../components/buttons/TestWithCreaButton.js";
import { Notifier } from "../notify/Notifier.js";
import { routeNotice } from "../notify/NoticePolicy.js";
import { isThreadQuiet } from "../notify/ThreadQuiet.js";
import type { Submission } from "../submissions/Submission.js";
import { SubmissionConfigs } from "../submissions/SubmissionConfigs.js";
import { SubmissionStatus } from "../submissions/SubmissionStatus.js";

/** The suggestion's text: no mention, so nobody is pinged. */
export const CREA_SUGGESTION = "The draft is ready to test. Open it in Crea to check that it works, with the assistant to help. What you do there is public.";

/**
 * Posts, once, under a submission's first draft, the suggestion to test it in Crea, with the button (owner,
 * 2026-12-18: the button appears only once there is a draft, and a prompt at the bottom recommends it). Nothing is
 * posted when the archive has testing off or the submission was rejected; a failure to post is logged, never thrown.
 */
export async function suggestTestWithCrea(submission: Submission): Promise<void> {
    if (!TestWithCreaButton.shown(submission.getGuildHolder())) return;
    if (submission.getConfigManager().getConfig(SubmissionConfigs.STATUS) === SubmissionStatus.REJECTED) return;
    if (!submission.getRevisionsManager().getCurrentRevision()) return;
    const channel = await submission.getSubmissionChannel();
    if (!channel) return;
    // Kept in a quiet archive (decision 113), under the daily cap; dropped in a thread an editor quietened (§11.7).
    if (routeNotice(submission.getGuildHolder(), "crea", channel.id, isThreadQuiet(submission)) !== "post") return;
    await Notifier.send("crea", channel, {
        content: CREA_SUGGESTION,
        components: [new ActionRowBuilder<ButtonBuilder>().addComponents(new TestWithCreaButton().getBuilder())],
        allowedMentions: { parse: [] },
    }).catch(error => console.error("Failed to suggest testing in Crea:", error));
}
