import type { Snowflake } from "discord.js";
import { isFeatureOn } from "../features/Features.js";
import type { GuildHolder } from "../GuildHolder.js";
import type { Submission } from "../submissions/Submission.js";
import { SubmissionConfigs } from "../submissions/SubmissionConfigs.js";

/**
 * A submission thread an editor quietened with `/review quiet on` (plan §11.7 "Quiet switches"): only the panel and
 * DMs remain, so routeNotice is asked with `quietThread` and drops even the exceptions (subscribers, auto-lookup, the
 * Crea suggestion, revision lines). It takes effect where quietBot is on; routeNotice posts everything otherwise.
 */

/** Whether an editor quietened this submission's thread (false with quietBot off). */
export function isThreadQuiet(submission: Submission): boolean {
    return isFeatureOn(submission.getGuildHolder(), "quietBot") && submission.getConfigManager().getConfig(SubmissionConfigs.QUIET);
}

/**
 * Whether a channel is a quietened submission thread. With quietBot off it answers false without looking anything up,
 * so archives that have not turned it on do no extra work.
 */
export async function isChannelQuiet(holder: GuildHolder, channelId: Snowflake): Promise<boolean> {
    if (!isFeatureOn(holder, "quietBot")) return false;
    const submission = await holder.getSubmissionsManager().getSubmission(channelId).catch(() => null);
    return submission ? isThreadQuiet(submission) : false;
}
