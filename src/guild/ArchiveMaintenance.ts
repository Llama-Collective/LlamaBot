import { currentJob } from "../staff/Jobs.js";
import { CategoryChannel, ChannelType, ForumChannel, GuildForumTag, Snowflake, SortOrderType } from "discord.js";
import { GlobalTag, RepositoryConfigs } from "../archive/RepositoryConfigs.js";
import { GuildConfigs } from "../config/GuildConfigs.js";
import type { GuildHolder } from "../GuildHolder.js";
import { SubmissionConfigs } from "../submissions/SubmissionConfigs.js";
import { SubmissionStatus } from "../submissions/SubmissionStatus.js";
import { SubmissionTags } from "../submissions/SubmissionTags.js";
import { chunkLines, getCodeAndDescriptionFromTopic } from "../utils/StringUtils.js";
import { DICTIONARY_STATUS_TAGS, mergeForumTags } from "./ForumTags.js";

/** Staff maintenance of the archive's forums (/mwa setuparchives, /editorpowers closeposts, closesubmissions, makeindex). */

export const SUBMISSION_CHANNEL_UNSET = 'Submission channel is not set. Please set it using `/mwa setsubmissions` command.';
export const SUBMISSION_CHANNEL_NOT_FORUM = 'Submission channel is not a valid forum channel. Please set it using `/mwa setsubmissions` command.';

/** The submissions forum, or why there is none: the message to show. Throws when the configured channel cannot be fetched. */
export async function resolveSubmissionForum(guildHolder: GuildHolder): Promise<{ forum: ForumChannel } | { problem: string }> {
    const submissionChannelId = guildHolder.getConfigManager().getConfig(GuildConfigs.SUBMISSION_CHANNEL_ID);
    if (!submissionChannelId) {
        return { problem: SUBMISSION_CHANNEL_UNSET };
    }
    const submissionChannel = await guildHolder.getGuild().channels.fetch(submissionChannelId);
    if (!submissionChannel || submissionChannel.type !== ChannelType.GuildForum) {
        return { problem: SUBMISSION_CHANNEL_NOT_FORUM };
    }
    return { forum: submissionChannel };
}

/** Archives every open, unpinned post in the archive forums. */
export async function closeArchivePosts(guildHolder: GuildHolder) {
    const currentCategories = guildHolder.getConfigManager().getConfig(GuildConfigs.ARCHIVE_CATEGORY_IDS);
    const allchannels = await guildHolder.getGuild().channels.fetch();
    const channels = allchannels.filter(channel => {
        return channel && channel.type === ChannelType.GuildForum && channel.parentId && currentCategories.includes(channel.parentId);
    }) as unknown as ForumChannel[];

    let visited = 0;
    for (const channel of channels.values()) {
        currentJob(guildHolder)?.checkpoint();
        const threads = await channel.threads.fetchActive();
        for (const thread of threads.threads.values()) {
            currentJob(guildHolder)?.progress("Checking archive threads", visited++);
            try {
                // check if pinned
                if (thread.flags.has("Pinned")) {
                    continue;
                }
                await thread.setArchived(true, 'Closing thread as part of closeEverything command');
            } catch (error) {
                console.error(`Error closing thread ${thread.name} (${thread.id}):`, error);
            }
        }
    }
}

/** Archives every open, unpinned submission thread that is not still in progress (new, waiting, needing endorsement). */
export async function closeSubmissionThreads(guildHolder: GuildHolder, submissionChannel: ForumChannel) {
    const threads = await submissionChannel.threads.fetchActive();
    const blacklist = [SubmissionStatus.NEW, SubmissionStatus.WAITING, SubmissionStatus.NEED_ENDORSEMENT];
    let visited = 0;
    for (const thread of threads.threads.values()) {
        currentJob(guildHolder)?.progress("Checking submission threads", visited++, threads.threads.size);
        const id = thread.id;
        const submission = await guildHolder.getSubmissionsManager().getSubmission(id);
        currentJob(guildHolder)?.checkpoint();
        if (submission && blacklist.includes(submission.getConfigManager().getConfig(SubmissionConfigs.STATUS))) {
            continue;
        }

        try {
            // check if pinned
            if (thread.flags.has("Pinned")) {
                continue;
            }

            await thread.setArchived(true, 'Closing submission as part of closeEverything command');
        } catch (error) {
            console.error(`Error closing submission ${thread.name} (${thread.id}):`, error);
        }
    }
}

/** The archive index (categories and their forums, by position, with codes and descriptions), in messages of at most 2000 characters. */
export async function buildArchiveIndex(guildHolder: GuildHolder): Promise<string[]> {
    const currentCategories = guildHolder.getConfigManager().getConfig(GuildConfigs.ARCHIVE_CATEGORY_IDS);

    const allChannels = await guildHolder.getGuild().channels.fetch();
    // get all categories in the guild

    let indexText = ['# Archive Index:'];
    const categories = Array.from(allChannels.filter(channel => {
        return channel && channel.type === ChannelType.GuildCategory && currentCategories.includes(channel.id)
    }).values()) as unknown as CategoryChannel[];

    for (const category of categories) {
        currentJob(guildHolder)?.checkpoint();
        await category.fetch(); // Ensure the category is fully fetched
    }
    // sort by position
    categories.sort((a, b) => {
        return a.position - b.position;
    });
    for (const category of categories) {
        indexText.push(`## ${category.name}`);
        const channels = Array.from(allChannels.filter(channel => {
            return channel && channel.type === ChannelType.GuildForum && channel.parentId === category.id
        }).values()) as unknown as ForumChannel[];

        // Ensure channels are fully fetched
        for (const channel of channels) {
            currentJob(guildHolder)?.checkpoint();
            await channel.fetch();
        }
        // sort by position
        channels.sort((a, b) => {
            return a.position - b.position;
        });

        for (const channel of channels) {
            const { code, description } = getCodeAndDescriptionFromTopic(channel.topic || '');
            indexText.push(`- [${code} ${channel.name}](${channel.url}): ${description || 'No description'}`);
        }
    }

    // send text in chunks of 2000 characters
    return chunkLines(indexText, 2000);
}

/** What setting up the archive's forums came to. */
export type ArchiveForumSetup =
    | { kind: 'ready'; channels: ForumChannel[] }
    /** The bot is not a member of the guild (members.me is missing). */
    | { kind: 'not-in-guild' }
    /** A forum's topic has no code, or two forums share one: the message to show. */
    | { kind: 'invalid'; message: string };

/**
 * Sets up the submissions forum (status tags, reaction), the dictionary forum (status tags), the archive categories'
 * permissions (bot, everyone, endorsers, editors) and every archive forum (global tags, reaction, sort order), and
 * checks each forum's topic has a unique code. Throws on a Discord error; the repository side is
 * RepositoryManager.setupArchives, given the forums.
 */
export async function configureArchiveForums(guildHolder: GuildHolder, submissionChannel: ForumChannel): Promise<ArchiveForumSetup> {
    const config = guildHolder.getConfigManager();
    const guild = guildHolder.getGuild();

    await submissionChannel.setAvailableTags(mergeForumTags(SubmissionTags, submissionChannel.availableTags));
    await submissionChannel.setDefaultReactionEmoji({
        name: '👍',
        id: null
    });

    const dictionaryChannelId = config.getConfig(GuildConfigs.DICTIONARY_CHANNEL_ID);
    if (dictionaryChannelId) {
        const dictionaryChannel = await guild.channels.fetch(dictionaryChannelId).catch(() => null);
        if (dictionaryChannel && dictionaryChannel.type === ChannelType.GuildForum) {
            await dictionaryChannel.setAvailableTags(mergeForumTags(DICTIONARY_STATUS_TAGS, dictionaryChannel.availableTags));
        }
    }

    const currentCategories = config.getConfig(GuildConfigs.ARCHIVE_CATEGORY_IDS);

    const allchannels = await guild.channels.fetch()

    // get all categories in the guild
    const categories = guild.channels.cache.filter(channel => {
        return channel && channel.type === ChannelType.GuildCategory && currentCategories.includes(channel.id)
    });

    const endorserRoles = config.getConfig(GuildConfigs.ENDORSE_ROLE_IDS);
    const editorRoles = config.getConfig(GuildConfigs.EDITOR_ROLE_IDS);

    const me = guild.members.me;

    if (!me) {
        return { kind: 'not-in-guild' };
    }

    for (const category of categories.values()) {
        // set permissions
        if (category.type !== ChannelType.GuildCategory) {
            continue;
        }

        const permissions = category.permissionOverwrites;

        // set permissions for the bot
        await permissions.edit(me, {
            SendMessages: true,
            SendMessagesInThreads: true,
            CreatePrivateThreads: true,
            CreatePublicThreads: true,
            ManageMessages: true,
            ManageThreads: true,
            AttachFiles: true,
            ReadMessageHistory: true,
            ViewChannel: true,
            ManageChannels: true,
            ManageWebhooks: true,
            ManageRoles: true,
            EmbedLinks: true,
        });

        await permissions.edit(guild.roles.everyone, {
            SendMessages: false,
            SendMessagesInThreads: false,
            AddReactions: true,
            CreatePrivateThreads: false,
            CreatePublicThreads: false,
        });


        for (const endorserRole of endorserRoles) {
            await permissions.edit(endorserRole, {
                SendMessagesInThreads: true,
            })
        }

        for (const editorRole of editorRoles) {
            await permissions.edit(editorRole, {
                SendMessagesInThreads: true,
                ManageThreads: true,
                ManageMessages: true,
                ManageChannels: true,
            })
        }
    }

    // get all channels in categories
    const channels = allchannels.filter(channel => {
        return channel && channel.type === ChannelType.GuildForum && channel.parentId && currentCategories.includes(channel.parentId)
    }) as unknown as ForumChannel[];

    const basicTagsConfig: GlobalTag[] = guildHolder.getRepositoryManager().getConfigManager().getConfig(RepositoryConfigs.GLOBAL_TAGS);
    // check each channel

    const basicTags: GuildForumTag[] = basicTagsConfig.map(t => ({
        name: t.name,
        emoji: t.emoji ? { name: t.emoji } : null,
        moderated: !!t.moderated,
    })) as GuildForumTag[];

    const codeMap = new Map<Snowflake, string>();
    for (const channel of channels.values()) {
        await channel.setAvailableTags(mergeForumTags(basicTags, channel.availableTags))
        await channel.setDefaultReactionEmoji({
            name: '👍',
            id: null
        })
        // await channel.setDefaultForumLayout(ForumLayoutType.ListView)
        await channel.setDefaultSortOrder(SortOrderType.CreationDate)

        // check if topic exists
        if (channel.topic) {
            const { code } = getCodeAndDescriptionFromTopic(channel.topic);
            if (code) {
                codeMap.set(channel.id, code);
            } else {
                return { kind: 'invalid', message: `Error: Channel ${channel.name} does not have a valid code in the topic. Please set the topic to include a code in the format "Code: <code>"` };
            }
        } else {
            return { kind: 'invalid', message: `Error: Channel ${channel.name} does not have a topic set. Please set the topic to include a code in the format "Code: <code>"` };
        }
    }


    // Check if codemap has duplicates
    const codes = Array.from(codeMap.values());
    const duplicates = codes.filter((code, index) => codes.indexOf(code) !== index);
    if (duplicates.length > 0) {
        return { kind: 'invalid', message: `Error: The following codes are duplicated across channels: ${duplicates.join(', ')}` };
    }

    return { kind: 'ready', channels };
}
