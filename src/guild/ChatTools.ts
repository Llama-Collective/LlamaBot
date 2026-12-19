import { currentJob } from "../staff/Jobs.js";
import { HISTORY_HELP, historyCursor, historyFields, historyPage, type HistoryQuery } from "../staff/History.js";
import { ChannelType, type GuildBasedChannel, type Message, type Snowflake } from "discord.js";
import { compatibleAudience } from "../conversation/ConversationAccess.js";
import { Tool, zodSchema } from "ai";
import z from "zod";
import { GuildConfigs } from "../config/GuildConfigs.js";
import type { GuildHolder } from "../GuildHolder.js";
import { base64ToInt8Array, generateQueryEmbeddings } from "../llm/EmbeddingUtils.js";
import { getAuthorName } from "../utils/AuthorUtils.js";
import { postToMarkdown } from "../utils/MarkdownUtils.js";
import { getPostCodesInText, transformOutputWithReferencesForEmbeddings } from "../utils/ReferenceUtils.js";
import { getCodeAndDescriptionFromTopic, truncateStringWithEllipsis } from "../utils/StringUtils.js";

/** A tool call the chat AI made: shown by /debug getqueries. */
export type ToolUsage = { toolName: string; query: string; };

/** Directory results and name-to-mention conversion must respect the audience hearing the answer. */
export function chatChannelVisible(source: GuildBasedChannel, message: Message) {
    const destination = message.channel.isThread() ? message.channel.parent : message.channel;
    if (!destination || destination.isDMBased() || source.isThread() || source.isVoiceBased()) return false;
    if (!source.isTextBased() && source.type !== ChannelType.GuildForum) return false;
    return compatibleAudience(source, destination);
}

/**
 * The tools the chat AI may call while answering a message: archive search, the dictionary, the server's channels,
 * warning a user, and (when the guild has one) the private fact base. Each call is recorded in toolUsage; dictionary
 * entries it read are added to dictionaryEntriesRetrieved (only those may be linked in the answer).
 */
export function buildChatTools(
    guildHolder: GuildHolder,
    message: Message,
    toolUsage: ToolUsage[],
    dictionaryEntriesRetrieved: Set<Snowflake>,
    earliestIncluded?: Snowflake,
): Record<string, Tool> {
    const repositoryManager = guildHolder.getRepositoryManager();
    const userManager = guildHolder.getUserManager();
    const privateFactBase = guildHolder.getFactManager();
    const guild = guildHolder.getGuild();

    let nextBefore = earliestIncluded;
    let reads = 0;
    const tools: Record<string, Tool> = {
        read_history: {
            description: HISTORY_HELP + " Current channel only.",
            inputSchema: z.object(historyFields),
            execute:async (args:Omit<HistoryQuery,"channel">) => {
                if (++reads > 6 || message.guildId !== guild.id) return "No more history is available for this answer.";
                toolUsage.push({toolName:"read_history",query:args.search ? "phrase search" : "earlier messages"});
                const before = historyCursor(args, nextBefore);
                const result = await historyPage(guildHolder,message.channelId,message.id,{...args,before,channel:null},async () => {
                    currentJob(guildHolder)?.checkpoint();
                    const member = await guild.members.fetch({user:message.author.id,force:true}).catch(() => null);
                    return member?.id === message.author.id ? member : null;
                }).catch(() => null);
                currentJob(guildHolder)?.checkpoint();
                if (result?.olderBefore && !args.search?.trim()) nextBefore = result.olderBefore;
                return result ?? "I couldn’t access earlier messages in this channel.";
            },
        },
        search: {
            description: 'Lookup designs and resources made by expert Minecraft redstone engineers using semantic search.',
            inputSchema: z.object({
                query: z.string().min(1).max(256).describe('The search query to find relevant Minecraft redstone designs and resources.'),
            }),
            outputSchema: zodSchema(
                z.object({
                    results: z.array(z.object({
                        title: z.string().describe('The title of the design.'),
                        code: z.string().describe('The identifier code for the design.'),
                        authors: z.string().describe('The authors of the design.'),
                        tags: z.array(z.string()).describe('List of tags associated with the design.'),
                        description: z.string().describe('A description of the design.'),
                    })).describe('Top 5 list of Minecraft redstone designs matching the search query.'),
                    error: z.string().nullable().describe('An error message, if an error occurred during the search.'),
                })
            ),
            execute: async (input: { query: string }) => {
                toolUsage.push({ toolName: 'search', query: input.query });
                const queryEmbeddings = await generateQueryEmbeddings([input.query.trim()]).catch(e => {
                    console.error('Error generating query embeddings:', e);
                    return null;
                });
                if (!queryEmbeddings) {
                    return { results: [], error: 'Error generating query embeddings' };
                }

                const postCodesInQuery = getPostCodesInText(input.query);

                try {
                    const queryEmbeddingVector = base64ToInt8Array(queryEmbeddings.embeddings[0]);
                    const results = [];

                    for (const code of postCodesInQuery) {
                        const entry = await repositoryManager.getEntryByPostCode(code);
                        if (entry) {
                            const data = entry.entry.getData();
                            const text = transformOutputWithReferencesForEmbeddings(postToMarkdown(data.records, data.styles, guildHolder.getSchemaStyles()), data.references);
                            results.push({
                                title: data.name,
                                code: data.code,
                                tags: data.tags.map(t => t.name),
                                authors: data.authors.map(a => getAuthorName(a)),
                                description: truncateStringWithEllipsis(text, 2000)
                            });
                        }
                    }

                    const toFetch = Math.max(0, 5 - results.length);
                    const closest = toFetch > 0 ? await repositoryManager.getClosest(queryEmbeddingVector, toFetch) : [];

                    for (const result of closest) {
                        const entry = await repositoryManager.getEntryByPostCode(result.identifier);
                        if (entry) {
                            const data = entry.entry.getData();
                            // first entry
                            const text = transformOutputWithReferencesForEmbeddings(postToMarkdown(data.records, data.styles, guildHolder.getSchemaStyles()), data.references);
                            results.push({
                                title: data.name,
                                code: data.code,
                                tags: data.tags.map(t => t.name),
                                authors: data.authors.map(a => getAuthorName(a)),
                                description: truncateStringWithEllipsis(text, 2000)
                            });
                        }
                    }
                    return { results, error: null };
                } catch (e) {
                    console.error('Error during search execution:', e);
                    return { results: [], error: 'Error during search execution' };
                }
            }
        },
        define: {
            description: 'Lookup Minecraft and redstone related terms from a custom dictionary of definitions.',
            inputSchema: z.object({
                query: z.string().min(1).max(256).describe('The search query to find relevant Minecraft and redstone definitions.'),
            }),
            outputSchema: zodSchema(
                z.object({
                    results: z.array(z.object({
                        terms: z.string().describe('The terms defined.'),
                        definition: z.string().describe('The definition.'),
                    })).describe('Top 5 list of definitions matching the search query.'),
                    error: z.string().nullable().describe('An error message, if an error occurred during the search.'),
                })
            ),
            execute: async (input: { query: string }) => {
                toolUsage.push({ toolName: 'define', query: input.query });
                const queryEmbeddings = await generateQueryEmbeddings([input.query.trim()]).catch(e => {
                    console.error('Error generating query embeddings:', e);
                    return null;
                });
                if (!queryEmbeddings) {
                    return { results: [], error: 'Error generating query embeddings' };
                }

                try {
                    const queryEmbeddingVector = base64ToInt8Array(queryEmbeddings.embeddings[0]);
                    const topResults = await guildHolder.getDictionaryManager().getClosest(queryEmbeddingVector, 5);
                    const results = [];
                    for (const result of topResults) {
                        const entry = await guildHolder.getDictionaryManager().getEntry(result.identifier);
                        if (entry) {
                            // first entry
                            const text = transformOutputWithReferencesForEmbeddings(entry.definition, entry.references);
                            results.push({
                                terms: entry.terms.join(', '),
                                definition: truncateStringWithEllipsis(text, 2000),
                            });
                            dictionaryEntriesRetrieved.add(entry.id);
                        }
                    }

                    return { results, error: null };
                } catch (e) {
                    console.error('Error during define execution:', e);
                    return { results: [], error: 'Error during define execution' };
                }
            }
        },
        channels: {
            description: 'Get more info about the server\'s channels to help direct users where they can find certain topics and designs. Use this if people ask where to find something.',
            inputSchema: z.object({}),
            outputSchema: zodSchema(
                z.object({
                    channels: z.array(z.object({
                        name: z.string().describe('The name of the channel.'),
                        topic: z.string().describe('The topic of the channel.'),
                        isArchiveChannel: z.boolean().describe('Whether the channel is an archive channel containing redstone designs.'),
                    })).describe('List of channels in the server.'),
                })
            ),
            execute: async (_input: {}) => {
                toolUsage.push({ toolName: 'channels', query: '' });
                const channels: { name: string; topic: string; isArchiveChannel: boolean }[] = [];
                const archiveCategories = guildHolder.getConfigManager().getConfig(GuildConfigs.ARCHIVE_CATEGORY_IDS) || [];
                const allchannels = guild.channels.cache;
                allchannels.forEach(channel => {
                    if ((channel.isTextBased() || channel.type === ChannelType.GuildForum) && !channel.isThread() &&
                        !channel.isVoiceBased() && chatChannelVisible(channel,message)) {
                        channels.push({
                            name: channel.name,
                            topic: getCodeAndDescriptionFromTopic(channel.topic || '').description,
                            isArchiveChannel: archiveCategories.includes(channel.parentId || ''),
                        });
                    }
                });
                return { channels };
            }
        },
        warn_user: {
            description: 'Issue a warning to a user about their behavior. Use this when a user is being disruptive, spamming, or trying to make you say inappropriate things. With 3 warnings, they will not be allowed to talk to you anymore for a month.',
            inputSchema: z.object({
                user_id: z.string().describe('The Discord user ID of the user to warn.'),
                reason: z.string().describe('The reason for the warning.'),
            }),
            outputSchema: zodSchema(
                z.object({
                    success: z.boolean().describe('Whether the warning was successfully issued.'),
                    numWarnings: z.number().describe('The number of warnings the user has received. Mention this in your response to help the moderators decide on further action.'),
                    error: z.string().nullable().describe('An error message, if an error occurred while issuing the warning.'),
                })
            ),
            execute: async (input: { user_id: string; reason: string }) => {
                // A user quoted in history did not initiate this conversation. Only the current speaker is eligible.
                if (input.user_id !== message.author.id || toolUsage.some(call => call.toolName === "warn_user")) {
                    return { success:false, numWarnings:0, error:"Only the current speaker can be warned once." };
                }
                toolUsage.push({ toolName: 'warn_user', query: `user_id: ${input.user_id}, reason: ${input.reason}` });
                try {
                    const member = await guild.members.fetch(input.user_id).catch(() => undefined);
                    if (!member) {
                        return { success: false, numWarnings: 0, error: 'User not found in guild' };
                    }

                    const userData = await userManager.getOrCreateUserData(input.user_id, 'Unknown');
                    if (!userData.llmWarnings) {
                        userData.llmWarnings = [];
                    }

                    userData.llmWarnings.push({
                        messageId: message.id,
                        timestamp: Date.now(),
                        reason: input.reason,
                    });

                    await userManager.saveUserData(userData);

                    return { success: true, numWarnings: userData.llmWarnings.filter(w => (Date.now() - w.timestamp) < (30 * 24 * 60 * 60 * 1000)).length, error: null };
                } catch (e) {
                    console.error('Error issuing warning to user:', e);
                    return { success: false, numWarnings: 0, error: 'Error issuing warning to user' };
                }
            }
        }
    };

    if (privateFactBase.isFactBaseEnabled()) {
        tools.facts = {
            description: 'Lookup information from the private question-answer database. This is the largest resource. Use this resource frequently to understand comprehensive knowledge about Minecraft, redstone, and common community practices. Always check this before making recommendations.',
            inputSchema: z.object({
                query: z.string().min(1).max(256).describe('The search query to find relevant factsheet information.'),
            }),
            outputSchema: zodSchema(
                z.object({
                    results: z.array(z.object({
                        question: z.string().describe('The question answered by the factsheet entry.'),
                        answer: z.string().describe('The answer provided by the factsheet entry.'),
                        category: z.string().describe('The category of the factsheet entry.'),
                        credibility: z.number().describe('The credibility level of the factsheet entry. Higher numbers indicate more credibility.'),
                    })).describe('Top 5 list of factsheet entries matching the search query.'),
                    error: z.string().nullable().describe('An error message, if an error occurred during the search.'),
                })
            ),
            execute: async (input: { query: string }) => {
                toolUsage.push({ toolName: 'facts', query: input.query });
                const queryEmbeddings = await generateQueryEmbeddings([input.query.trim()]).catch(e => {
                    console.error('Error generating query embeddings:', e);
                    return null;
                });
                if (!queryEmbeddings) {
                    return { results: [], error: 'Error generating query embeddings' };
                }
                try {
                    const queryEmbeddingVector = base64ToInt8Array(queryEmbeddings.embeddings[0]);
                    const results = await privateFactBase.getClosest(queryEmbeddingVector, 5);
                    const data = [];
                    for (const result of results) {
                        const sheet = await privateFactBase.getFact(result.identifier);
                        if (sheet) {
                            data.push({
                                question: sheet.question,
                                answer: sheet.answer,
                                category: sheet.category,
                                credibility: sheet.citations.length,
                            });
                        }
                    }
                    return { results: data, error: null };
                } catch (e) {
                    console.error('Error during factsheet query execution:', e);
                    return { results: [], error: 'Error during factsheet query execution' };
                }
            }
        }
    }

    return tools;
}
