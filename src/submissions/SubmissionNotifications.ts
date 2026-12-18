import { TextThreadChannel } from "discord.js";
import { GuildConfigs } from "../config/GuildConfigs.js";
import { Notifier } from "../notify/Notifier.js";
import { splitIntoChunks } from "../utils/StringUtils.js";
import type { Submission } from "./Submission.js";
import { SubmissionConfigs } from "./SubmissionConfigs.js";

/**
 * Tells the people who review a submission that it is ready for them: the editor picked by rotation (when on), and
 * the members subscribed to its archive channel.
 */
export async function sendNotificationsToSubscribers(submission: Submission, channel: TextThreadChannel) {
    const guildHolder = submission.getGuildHolder();
    const subscriptionManager = guildHolder.getUserSubscriptionManager();
    const archiveChannelId = submission.getConfigManager().getConfig(SubmissionConfigs.ARCHIVE_CHANNEL_ID);
    const subscribers = await subscriptionManager.getSubscribersForChannel(archiveChannelId);

    // editor rotation
    if (guildHolder.getConfigManager().getConfig(GuildConfigs.EDITOR_ROTATION_ENABLED)) {
        const nextEditor = await guildHolder.getNextEditorForRotation();
        if (nextEditor) {
            const message = `An editor has been automatically assigned to this submission: <@${nextEditor.id}>.`;
            await Notifier.send('assignment', channel, { content: message });
        }
    }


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
        for (const msg of message) {
            await Notifier.send('subscribers', channel, { content: msg });
        }
    }
}
