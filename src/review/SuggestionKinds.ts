import { ChannelType } from "discord.js";
import { SubmissionConfigs } from "../submissions/SubmissionConfigs.js";
import { registerSuggestionKind } from "./Suggestions.js";

/**
 * What accepting the review board's own kinds of suggestion does (relations are archive health's).
 * - `move` (decision 73): moving messages is the existing two-step "Mark Convo Start/End" flow, which a person runs;
 *   accepting records the decision and the board answers with links to the first and last message.
 * - `tag` (decision 81): adds `payload.tag` and removes `payload.remove`, by name, among the tags the submission's
 *   archive channel offers. Staff decide, so moderated tags are allowed.
 */

registerSuggestionKind("move", async () => { /* run by a person from the links the board gives */ });

registerSuggestionKind("tag", async (submission, suggestion) => {
    const config = submission.getConfigManager();
    const channelId = config.getConfig(SubmissionConfigs.ARCHIVE_CHANNEL_ID);
    const channel = channelId ? await submission.getGuildHolder().getGuild().channels.fetch(channelId).catch(() => null) : null;
    if (!channel || channel.type !== ChannelType.GuildForum) throw new Error("The submission has no archive channel to take tags from.");
    const tags = [...(config.getConfig(SubmissionConfigs.TAGS) ?? [])];
    const add = suggestion.payload.tag ? channel.availableTags.find(tag => tag.name === suggestion.payload.tag) : undefined;
    if (suggestion.payload.tag && !add) throw new Error(`The channel no longer offers the tag ${suggestion.payload.tag}.`);
    const next = tags.filter(tag => tag.name !== suggestion.payload.remove);
    if (add && !next.some(tag => tag.id === add.id)) next.push({ id: add.id, name: add.name });
    config.setConfig(SubmissionConfigs.TAGS, next);
});
