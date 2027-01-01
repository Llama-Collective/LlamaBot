import type { Snowflake } from "discord.js";
import type { Submission } from "./Submission.js";
import { SubmissionConfigs } from "./SubmissionConfigs.js";

/** A staff-requested draft has a human contact for its checklist and notices. This grants no permissions. */
export function submissionContact(submission: Submission, owner: Snowflake | null | undefined): Snowflake | null {
    return submission.getConfigManager().getConfig(SubmissionConfigs.CONVERSATION)?.requestedBy ?? owner ?? null;
}
