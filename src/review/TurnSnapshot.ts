import { lastReviewChange } from "./ReviewChange.js";
import { RESTJSONErrorCodes, SnowflakeUtil } from "discord.js";
import { GuildConfigs } from "../config/GuildConfigs.js";
import { feedbackFor } from "../agent/FeedbackAccess.js";
import { pendingChanges } from "../agent/PendingStore.js";
import { isFeatureOn } from "../features/Features.js";
import type { Submission } from "../submissions/Submission.js";
import { SubmissionConfigs } from "../submissions/SubmissionConfigs.js";
import { submissionContact } from "../submissions/SubmissionContact.js";
import { countedEndorsers, hasRequiredSettings } from "../submissions/SubmissionRules.js";
import { isDiscordAuthor } from "../utils/AuthorUtils.js";
import { deriveTurn, type TurnSetting, type TurnSnapshot, type TurnState, type TurnStatus } from "./TurnState.js";

/**
 * Reads the snapshot TurnState.deriveTurn needs from a submission (kept apart so TurnState stays pure). Reads only
 * what is stored and the thread's owner, without opening an archived thread.
 */
export async function readTurnSnapshot(submission: Submission, now: number = Date.now(), reportDeleted = false): Promise<TurnSnapshot> {
    const config = submission.getConfigManager();
    const holder = submission.getGuildHolder();
    const agent = isFeatureOn(holder, "submissionAgent");
    const guildConfig = submission.getGuildHolder().getConfigManager();
    const status = config.getConfig(SubmissionConfigs.STATUS) as string as TurnStatus;
    const authors = config.getConfig(SubmissionConfigs.AUTHORS);
    const archiveChannelId = config.getConfig(SubmissionConfigs.ARCHIVE_CHANNEL_ID);
    const tags = config.getConfig(SubmissionConfigs.TAGS);
    const images = config.getConfig(SubmissionConfigs.IMAGES);
    const attachments = config.getConfig(SubmissionConfigs.ATTACHMENTS);

    const missingSettings: TurnSetting[] = [];
    if (!hasRequiredSettings({ authors, archiveChannelId, tags, images, attachments })) {
        if (authors === null) missingSettings.push("authors");
        if (!archiveChannelId) missingSettings.push("channel");
        if (tags == null) missingSettings.push("tags");
        if (images === null) missingSettings.push("images");
        if (attachments === null) missingSettings.push("attachments");
    }

    const endorsementsRequired = submission.areEndorsersRequired() ? submission.getRequiredEndorsementsCount() : 0;
    const endorsers = countedEndorsers(config.getConfig(SubmissionConfigs.ENDORSERS), authors, guildConfig.getConfig(GuildConfigs.SELF_ENDORSEMENT_DISALLOWED));

    const authorIds = new Set((authors ?? []).filter(author => !author.dontDisplay).filter(isDiscordAuthor).map(author => author.id));
    const channel = await submission.getSubmissionChannel(true, reportDeleted).catch(error => {
        if (reportDeleted && error?.code === RESTJSONErrorCodes.UnknownChannel) throw error;
        return null;
    });
    const contact = submissionContact(submission, channel?.ownerId);
    if (contact) authorIds.add(contact);

    const currentRef = submission.getRevisionsManager().getCurrentRevision();
    let currentRevision: TurnSnapshot["currentRevision"] = null;
    if (currentRef) {
        const data = await submission.getRevisionsManager().getRevisionById(currentRef.id);
        const description = data?.records?.description;
        currentRevision = {
            id: currentRef.id, at: data?.timestamp ?? snowflakeTime(currentRef.id),
            messageId: data?.messageIds?.[0],
            description: typeof description === "string" ? description : undefined,
        };
    }

    const reason = status === "rejected" ? config.getConfig(SubmissionConfigs.REJECTION_REASON)
        : status === "retracted" ? config.getConfig(SubmissionConfigs.RETRACTION_REASON) : "";

    return {
        status,
        statusReason: reason,
        createdAt: snowflakeTime(submission.getId()),
        missingSettings,
        onHold: config.getConfig(SubmissionConfigs.ON_HOLD),
        holdReason: config.getConfig(SubmissionConfigs.HOLD_REASON),
        locked: config.getConfig(SubmissionConfigs.IS_LOCKED),
        lockReason: config.getConfig(SubmissionConfigs.LOCK_REASON),
        endorsersGiven: endorsers.map(endorser => endorser.id),
        endorsementsRequired,
        authors: [...authorIds],
        currentRevision,
        feedback: feedbackFor(submission).filter(item => item.state === "open"),
        pendingChanges: agent ? pendingChanges(submission) : [],
        candidates: isFeatureOn(holder, "fileCandidates") ? config.getConfig(SubmissionConfigs.CANDIDATES).filter(candidate => candidate.state === "open") : [],
        lastLooked: config.getConfig(SubmissionConfigs.LAST_LOOKED),
        reviewChange: lastReviewChange(submission),
        now,
    };
}

/** Whose turn it is on the submission now. */
export async function submissionTurn(submission: Submission, now: number = Date.now()): Promise<TurnState> {
    return deriveTurn(await readTurnSnapshot(submission, now));
}

/** When a snowflake was made (thread ids, message ids and revision ids are all snowflakes). */
function snowflakeTime(id: string): number {
    try {
        return Number(SnowflakeUtil.timestampFrom(id));
    } catch {
        return 0;
    }
}
