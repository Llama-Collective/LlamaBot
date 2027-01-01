import { TextThreadChannel } from "discord.js";
import { GuildConfigs } from "../config/GuildConfigs.js";
import { isFeatureOn } from "../features/Features.js";
import { currentActionState, tellPerson } from "../notify/DirectNotice.js";
import { routeNotice } from "../notify/NoticePolicy.js";
import { Notifier } from "../notify/Notifier.js";
import { assignmentText } from "../notify/StatusNotices.js";
import { isThreadQuiet } from "../notify/ThreadQuiet.js";
import { splitIntoChunks } from "../utils/StringUtils.js";
import type { Submission } from "./Submission.js";
import { SubmissionConfigs } from "./SubmissionConfigs.js";
import { renderPanel } from "./SubmissionPanel.js";

/**
 * Tells the people who review a submission that it is ready for them: the editor picked by rotation (when on), and
 * the members subscribed to its archive channel. With quietBot on, the editor is shown in the panel and told by DM
 * instead of a ping; subscribers keep their mentions (decision 67) unless an editor quietened the thread.
 */
export async function sendNotificationsToSubscribers(submission: Submission, channel: TextThreadChannel) {
    const guildHolder = submission.getGuildHolder();
    const subscriptionManager = guildHolder.getUserSubscriptionManager();
    const archiveChannelId = submission.getConfigManager().getConfig(SubmissionConfigs.ARCHIVE_CHANNEL_ID);
    const subscribers = await subscriptionManager.getSubscribersForChannel(archiveChannelId);

    // Archives using the assignment queue pick when the draft becomes reviewable, independently of subscriptions.
    if (!isFeatureOn(guildHolder, "editorAssignments") && guildHolder.getConfigManager().getConfig(GuildConfigs.EDITOR_ROTATION_ENABLED)) {
        const nextEditor = await guildHolder.getNextEditorForRotation();
        if (nextEditor) {
            if (routeNotice(guildHolder, 'assignment', channel.id) === 'post') {
                const message = `An editor has been automatically assigned to this submission: <@${nextEditor.id}>.`;
                await Notifier.send('assignment', channel, { content: message });
            } else {
                await assignQuietly(submission, channel, nextEditor.id);
            }
        }
    }


    if (!subscribers.length) return;
    const members = await guildHolder.getGuild().members.fetch({
        user: subscribers
    });
    const ids = [];
    for (const userId of subscribers) {
        if (members.has(userId)) {
            ids.push(userId);
        }
    }

    if (ids.length > 0) {
        const message = splitIntoChunks(`Notifying ${ids.length} members subscribed to <#${archiveChannelId}>: ${ids.map(m => `<@${m}>`).join(' ')}`, 2000);
        const quietThread = isThreadQuiet(submission);
        for (const msg of message) {
            if (routeNotice(guildHolder, 'subscribers', channel.id, quietThread) !== 'post') continue;
            await Notifier.send('subscribers', channel, { content: msg });
        }
    }
}

/**
 * quietBot: the editor picked by rotation is stored (the panel's AssignmentSection shows "Editor: @them") and told by
 * DM; only if their DMs are closed does one line in the thread name them (DirectNotice.tellPerson).
 */
async function assignQuietly(submission: Submission, channel: TextThreadChannel, editorId: string): Promise<void> {
    const config = submission.getConfigManager();
    config.setConfig(SubmissionConfigs.ASSIGNED_EDITOR, editorId);
    await submission.save();
    const statusMessageId = config.getConfig(SubmissionConfigs.STATUS_MESSAGE_ID);
    const statusMessage = statusMessageId ? await channel.messages.fetch(statusMessageId).catch(() => null) : null;
    if (statusMessage) await renderPanel(submission, statusMessage).catch(error => console.error("Could not redraw the panel:", error));
    const name = config.getConfig(SubmissionConfigs.NAME) || channel.name;
    await tellPerson(submission, editorId, assignmentText(name), currentActionState(submission), 'assignment');
}
