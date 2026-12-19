import { submissionContact } from "./SubmissionContact.js";
import { ActionRowBuilder, ButtonBuilder, escapeMarkdown } from "discord.js";
import { PublishButton } from "../components/buttons/PublishButton.js";
import { GuildConfigs } from "../config/GuildConfigs.js";
import { isFeatureOn } from "../features/Features.js";
import { clearActionLine, currentActionState, tellOwnerOfStatus } from "../notify/DirectNotice.js";
import { routeNotice } from "../notify/NoticePolicy.js";
import { Notifier } from "../notify/Notifier.js";
import { reclassifyAuthors } from "../utils/AuthorLookup.js";
import type { Submission } from "./Submission.js";
import { SubmissionConfigs } from "./SubmissionConfigs.js";
import { sendNotificationsToSubscribers } from "./SubmissionNotifications.js";
import { checkStatusMessage, renderPanel, updateTags } from "./SubmissionPanel.js";
import { countedEndorsers, hasRequiredSettings, isOpenStatus, nextStatus } from "./SubmissionRules.js";
import { markBoardDirty } from "../review/BoardMessage.js";
import { SubmissionStatus } from "./SubmissionStatus.js";

/** A submission's status: when it can be published, and what changes (panel, status, notices, tags) when it is updated. */

export function getRequiredEndorsementsCount(submission: Submission): number {
    const count = submission.getGuildHolder().getConfigManager().getConfig(GuildConfigs.MIN_ENDORSEMENTS_REQUIRED);
    return Math.max(0, count);
}

export function areEndorsersRequired(submission: Submission): boolean {
    return submission.getGuildHolder().getConfigManager().getConfig(GuildConfigs.ENDORSE_ROLE_IDS).length > 0
        && getRequiredEndorsementsCount(submission) > 0;
}

/** Whether every setting is chosen, there is a current revision and (unless withoutEndorsers) enough endorsements count. */
export function isPublishable(submission: Submission, withoutEndorsers: boolean = false): boolean {
    const config = submission.getConfigManager();
    if (!hasRequiredSettings({
        authors: config.getConfig(SubmissionConfigs.AUTHORS),
        archiveChannelId: config.getConfig(SubmissionConfigs.ARCHIVE_CHANNEL_ID),
        tags: config.getConfig(SubmissionConfigs.TAGS),
        images: config.getConfig(SubmissionConfigs.IMAGES),
        attachments: config.getConfig(SubmissionConfigs.ATTACHMENTS),
    })) {
        // If any of the required fields are missing, we cannot proceed
        return false;
    }

    const current = submission.getRevisionsManager().getCurrentRevision();
    if (!current) {
        // If there is no current revision, we cannot proceed
        return false;
    }

    // check endorsers
    if (!withoutEndorsers && areEndorsersRequired(submission)) {
        // check if self endorsement is disallowed, if so filter out endorsers that are also authors
        const endorsers = countedEndorsers(
            config.getConfig(SubmissionConfigs.ENDORSERS),
            config.getConfig(SubmissionConfigs.AUTHORS),
            submission.getGuildHolder().getConfigManager().getConfig(GuildConfigs.SELF_ENDORSEMENT_DISALLOWED),
        );

        if (endorsers.length < getRequiredEndorsementsCount(submission)) {
            // If the submission does not meet the endorsement threshold, we cannot proceed
            return false;
        }
    }

    return true; // All conditions met, submission is publishable
}

/**
 * Brings everything shown about the submission up to date: refreshes its authors and endorsers from Discord, redraws
 * the panel, moves the status on (telling the owner, and the reviewers when it becomes ready for them) and sets the
 * thread's tags. An archived thread is opened for it and closed again. A failure is logged, never thrown.
 */
export async function statusUpdated(submission: Submission) {
    const config = submission.getConfigManager();
    const guildHolder = submission.getGuildHolder();
    try {
        await checkStatusMessage(submission); // very very very rarely, for some reason status message gets sent but the id is not saved. This is a safeguard against that.
        const statusMessageId = config.getConfig(SubmissionConfigs.STATUS_MESSAGE_ID);
        if (!statusMessageId) {
            throw new Error('Status message not sent yet!');
        }

        const channel = await submission.getSubmissionChannel(true);
        if (!channel) {
            throw new Error('Submission channel not found');
        }

        const contact = submissionContact(submission, channel.ownerId);
        const wasArchived = channel.archived;
        if (wasArchived) {
            await channel.setArchived(false);
        }

        const message = await channel.messages.fetch(statusMessageId).catch(() => null);

        if (!message) {
            throw new Error('Status message not found');
        }

        const updatedAuthors = await reclassifyAuthors(guildHolder, config.getConfig(SubmissionConfigs.AUTHORS) || []);
        if (updatedAuthors.length > 0) {
            config.setConfig(SubmissionConfigs.AUTHORS, updatedAuthors);
        }

        const updatedEndorsers = await reclassifyAuthors(guildHolder, config.getConfig(SubmissionConfigs.ENDORSERS) || []);
        if (updatedEndorsers.length > 0) {
            config.setConfig(SubmissionConfigs.ENDORSERS, updatedEndorsers);
        }

        await renderPanel(submission, message);


        const status = config.getConfig(SubmissionConfigs.STATUS);
        const next = nextStatus(status, isPublishable(submission, true), isPublishable(submission));
        if (next === SubmissionStatus.NEED_ENDORSEMENT) {
            // If the submission is publishable but needs endorsement, we notify the owner
            config.setConfig(SubmissionConfigs.STATUS, SubmissionStatus.NEED_ENDORSEMENT);
            if (status === SubmissionStatus.NEW) {
                // quietBot: nobody is told; the panel and the review board carry it.
                if (routeNotice(guildHolder, 'status', channel.id) === 'post') {
                    await Notifier.send('status', channel, {
                        content: `<@${contact}> Your submission now requires endorsement before it can be published. Please wait for the endorsers to review it. Do not ping them directly, they will review it when they have time.`,
                    });
                }
                if (areEndorsersRequired(submission)) {
                    sendNotificationsToSubscribers(submission, channel).catch((e) => {
                        console.error('Error sending notifications to subscribers:', e);
                    });
                }
            }
        } else if (next === SubmissionStatus.WAITING) {
            config.setConfig(SubmissionConfigs.STATUS, SubmissionStatus.WAITING);

            if (config.getConfig(SubmissionConfigs.ON_HOLD)) {
                // quietBot: the owner was told when the hold was placed; the panel shows it.
                if (routeNotice(guildHolder, 'status', channel.id) === 'post') {
                    await Notifier.send('status', channel, {
                        content: `<@${contact}> Your submission is now ready to be published, but it is currently on hold. Editors must release the hold before it can be published. The reason for the hold is: ${escapeMarkdown(config.getConfig(SubmissionConfigs.HOLD_REASON)) || 'No reason provided.'}`,
                        allowedMentions: { parse: [], users: contact ? [contact] : [] },
                    });
                }
            } else {
                if (routeNotice(guildHolder, 'status', channel.id) === 'post') {
                    const publishButton = new PublishButton().getBuilder(false);

                    await Notifier.send('status', channel, {
                        content: `<@${contact}> Congratulations! Your submission is now ready to be published! Click the button below to proceed.`,
                        components: [new ActionRowBuilder<ButtonBuilder>().addComponents(publishButton)]
                    });
                } else {
                    // quietBot: the panel shows it (redrawn below) and only the owner, who must press Publish, is told.
                    await tellOwnerOfStatus(submission, 'ready');
                }

                if (!areEndorsersRequired(submission)) {
                    sendNotificationsToSubscribers(submission, channel).catch((e) => {
                        console.error('Error sending notifications to subscribers:', e);
                    });
                }
            }
        }

        if (isFeatureOn(guildHolder, 'quietBot') && config.getConfig(SubmissionConfigs.STATUS) !== status) {
            // quietBot: the panel is the only place the status shows, so it is redrawn once the status has moved on.
            await renderPanel(submission, message);
        }
        // A line naming someone whose DMs are closed goes once the state it was about has moved on (none: nothing).
        await clearActionLine(submission, currentActionState(submission));

        if (isFeatureOn(guildHolder, "editorAssignments")) {
            const rotation = guildHolder.getEditorRotation();
            const assigned = config.getConfig(SubmissionConfigs.ASSIGNED_EDITOR);
            if (!isOpenStatus(config.getConfig(SubmissionConfigs.STATUS)) && assigned) {
                await rotation.change(submission, { action: "closed", by: "bot" });
            } else if (assigned && (assigned === contact || updatedAuthors.some(author => "id" in author && author.id === assigned))) {
                await rotation.change(submission, { action: "ineligible", by: "bot" });
            } else if (next === SubmissionStatus.NEED_ENDORSEMENT && !assigned) {
                // A post already ready for the author to publish does not need a new volunteer.
                await rotation.change(submission, { action: "automatic", by: "bot" });
            }
        }
        markBoardDirty(guildHolder);

        await updateTags(submission); // Update tags based on the current status

        if (wasArchived) {
            await channel.setArchived(true);
        }
    } catch (error) {
        console.error('Error updating status:', error);
    }

}
