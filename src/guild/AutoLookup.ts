import { discordUrl } from "../ui/DiscordLimits.js";
import { embedGroups } from "../ui/Messages.js";
import { color } from "../ui/Colors.js";
import { EmbedBuilder, Message, MessageFlags } from "discord.js";
import { GuildConfigs } from "../config/GuildConfigs.js";
import type { GuildHolder } from "../GuildHolder.js";
import { Notifier } from "../notify/Notifier.js";
import { routeNotice } from "../notify/NoticePolicy.js";
import { isChannelQuiet } from "../notify/ThreadQuiet.js";
import { getAuthorsString } from "../utils/AuthorUtils.js";
import { getDiscordLinksInText, getDiscordServersFromReferences, getIndexEntryFromDiscordLinkReference, getPostCodesInText, populateDiscordServerInfoInReferences, transformOutputWithReferencesForDiscord } from "../utils/ReferenceUtils.js";
import { truncateStringWithEllipsis } from "../utils/StringUtils.js";
import { getPostThumbnailURL } from "./PostThumbnail.js";

/**
 * Auto-lookup and auto-join: embeds for the archive entries a message names (by post code, alias or link to the
 * post) and invite links for the Discord servers it links to, in reply to it.
 */
export class AutoLookup {
    constructor(private readonly guildHolder: GuildHolder) { }

    public async getReferenceEmbedsFromMessage(content: string, autoLookupEnabled: boolean, autoJoinEnabled: boolean, maxEmbeds: number = 3) {
        const guildId = this.guildHolder.getGuildId();

        let discordServerMatches = getDiscordLinksInText(content);
        const aliasCodes = new Set<string>();
        if (discordServerMatches.length > 0) {
            // apply aliases
            const aliases = await this.guildHolder.getAliasManager().getAliases();
            discordServerMatches = discordServerMatches.filter(ref => {
                const alias = aliases.get(ref.url);
                if (alias) {
                    aliasCodes.add(alias);
                    return false;
                }
                return true;
            });
        }

        const repositoryManager = this.guildHolder.getRepositoryManager();

        const embeds = [];
        if (autoLookupEnabled) {

            const internalDiscordLinks = discordServerMatches.filter(ref => ref.server === guildId).slice(0, 3);

            const postCodeMatches = getPostCodesInText(content);
            if (aliasCodes.size > 0) {
                for (const code of aliasCodes) {
                    if (!postCodeMatches.includes(code)) {
                        postCodeMatches.push(code);
                    }
                }
            }

            if (internalDiscordLinks.length > 0 || postCodeMatches.length > 0) {

                const index = await repositoryManager.getIndexManager().getArchiveIndex();

                const toSend: {
                    code: string;
                    oldCode: string | null;
                    moved: boolean;
                }[] = [];

                for (const discordLink of internalDiscordLinks) {
                    const indexResults = getIndexEntryFromDiscordLinkReference(discordLink, index);

                    if (!indexResults) {
                        continue;
                    }

                    if (toSend.find(item => item.code === indexResults.entry.code)) {
                        continue;
                    }

                    toSend.push({
                        code: indexResults.entry.code,
                        oldCode: null,
                        moved: false
                    });
                }

                for (const postCode of postCodeMatches) {
                    const id = index.codeToId.get(postCode.toUpperCase());
                    if (!id) {
                        continue;
                    }

                    const data = index.idToData.get(id);
                    if (!data) {
                        continue;
                    }

                    if (toSend.find(item => item.code === data.code)) {
                        continue;
                    }

                    if (data.code.toUpperCase() !== postCode.toUpperCase()) {
                        toSend.push({
                            code: data.code,
                            oldCode: postCode,
                            moved: false,
                        });
                    } else {
                        toSend.push({
                            code: data.code,
                            oldCode: null,
                            moved: false,
                        });
                    }

                }

                if (toSend.length > maxEmbeds) {
                    toSend.splice(maxEmbeds);
                }


                for (const data of toSend) {
                    const found = await repositoryManager.getEntryByPostCode(data.code);
                    if (!found) {
                        continue;
                    }

                    const entryData = found.entry.getData();
                    if (!entryData.post) {
                        continue;
                    }

                    let name;

                    if (data.oldCode) {
                        name = `${data.oldCode} → ${entryData.code}: ${entryData.name}`;
                    } else if (data.moved) {
                        name = `${entryData.code} (moved): ${entryData.name}`;
                    } else {
                        name = entryData.code + ': ' + entryData.name;
                    }
                    const authors = getAuthorsString(entryData.authors);
                    const tags = entryData.tags.map(tag => tag.name).join(', ');
                    const description = entryData.records.description as string || '';
                    const imageURL = await getPostThumbnailURL(this.guildHolder, entryData);


                    const textArr = [
                        `**Authors:** ${authors}`,
                        `**Tags:** ${tags || 'None'}`,
                    ];
                    if (description) {
                        textArr.push('\n' + transformOutputWithReferencesForDiscord(description, entryData.references));
                    }
                    const embed = new EmbedBuilder()
                        .setTitle(truncateStringWithEllipsis(name, 256))
                        .setDescription(truncateStringWithEllipsis(textArr.join('\n'), 500))
                        .setColor(color.teal);
                    if (entryData.post?.threadURL && discordUrl(entryData.post.threadURL)) embed.setURL(entryData.post.threadURL);
                    if (imageURL) {
                        embed.setThumbnail(imageURL);
                    }

                    embeds.push(embed);
                }
            }
        }

        // check for discord server references
        if (autoJoinEnabled) {
            const externalDiscordServerMatches = discordServerMatches.filter(ref => ref.server !== guildId);
            if (externalDiscordServerMatches.length > 0) {
                await populateDiscordServerInfoInReferences(externalDiscordServerMatches, this.guildHolder);
                const matches = getDiscordServersFromReferences(externalDiscordServerMatches);
                if (matches.length > 0) {

                    const newText = [];
                    for (const match of matches) {
                        newText.push(`**${match.name}**: ${match.joinURL}`);
                    }

                    const embed = new EmbedBuilder().setTitle('Server Invite Links').setDescription(truncateStringWithEllipsis(newText.join('\n'), 1000)).setColor(color.teal)
                    embeds.push(embed);
                }
            }
        }

        return embeds;
    }

    /** Replies to a message with the embeds for what it references, when auto-lookup or auto-join is on. */
    public async handleMessageReferences(message: Message) {
        const autoLookupEnabled = this.guildHolder.getConfigManager().getConfig(GuildConfigs.AUTOLOOKUP_ENABLED);
        const autoJoinEnabled = this.guildHolder.getConfigManager().getConfig(GuildConfigs.AUTOJOIN_ENABLED);
        if (!autoLookupEnabled && !autoJoinEnabled) {
            return;
        }

        const embeds = await this.getReferenceEmbedsFromMessage(message.content, autoLookupEnabled, autoJoinEnabled);

        // Kept in a quiet archive (decision 75); dropped in a thread an editor quietened (§11.7).
        if (embeds.length > 0 && routeNotice(this.guildHolder, 'autolookup', message.channelId, await isChannelQuiet(this.guildHolder, message.channelId)) === 'post') {
            for (const group of embedGroups(embeds)) await Notifier.reply('autolookup', message, {
                embeds: group,
                flags: [
                    MessageFlags.SuppressNotifications,
                ],
                allowedMentions: {
                    parse: []
                }
            }).catch(console.error);
        }
    }
}
