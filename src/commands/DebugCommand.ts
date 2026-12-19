import { AttachmentBuilder, ChatInputCommandInteraction, ChannelType, Collection, ForumChannel, GuildMember, InteractionContextType, MessageFlags, SlashCommandBuilder, Snowflake, PermissionFlagsBits } from "discord.js";
import { GuildHolder } from "../GuildHolder.js";
import { Command } from "../interface/Command.js";
import { SysAdmin } from "../Bot.js";
import { replyEphemeral, splitIntoChunks, truncateStringWithEllipsis } from "../utils/Util.js";
import { deleteACAImportThreadsTask, importACAChannelTask, importLRSChannelTask } from "../archive/Tasks.js";
import { SetTemplateModal } from "../components/modals/SetTemplateModal.js";
import { Author, AuthorType } from "../submissions/Author.js";
import { GuildConfigs } from "../config/GuildConfigs.js";
import got from "got";
import Path from "path";
import { Notifier } from "../notify/Notifier.js";
import { DICTIONARY_STATUS_TAGS, mergeForumTags } from "../guild/ForumTags.js";
import { describeSwapAuthor, isSwapTarget } from "../maintenance/AuthorSwap.js";
import { analyzeZipDownload, formatDebugSize, isLikelyImage, optimizeImageDownload, optimizeWdlDownload } from "../maintenance/DebugFiles.js";
import { sessionDescription } from "../crea/SessionAttachment.js";
import { importDictionaryEntries } from "../maintenance/DictionaryImport.js";
import { archiveAuthorsReport, hasArchiveChannels, memberStats, submissionsReport } from "../maintenance/Exports.js";
import { refreshAllRevisions } from "../maintenance/RevisionRefresh.js";
import { refreshAllSubmissionStatuses } from "../maintenance/SubmissionStatusRefresh.js";
import { swapAuthorFromUser, swapReplacementFromUser, swapUser, SwapUserResult } from "../maintenance/SwapUser.js";

export class DebugCommand implements Command {
    getID(): string {
        return "debug";
    }

    getBuilder(_guildHolder: GuildHolder): SlashCommandBuilder {
        const data = new SlashCommandBuilder()
            .setName(this.getID())
            .setDescription('Debug utilities (SysAdmin only)')
            .setContexts(InteractionContextType.Guild)
            .setDefaultMemberPermissions(PermissionFlagsBits.Administrator);
        data
            .addSubcommand(sub =>
                sub
                    .setName('importaca')
                    .setDescription('Import an ACA forum channel into submissions')
                    .addChannelOption(opt =>
                        opt
                            .setName('channel')
                            .setDescription('ACA forum channel to import from')
                            .setRequired(true)
                            .addChannelTypes(ChannelType.GuildForum)
                    )
            )
            .addSubcommand(sub =>
                sub
                    .setName('importlrs')
                    .setDescription('Import an LRS forum channel into submissions')
                    .addChannelOption(opt =>
                        opt
                            .setName('channel')
                            .setDescription('LRS forum channel to import from')
                            .setRequired(true)
                            .addChannelTypes(ChannelType.GuildText)
                    )
            )
            .addSubcommand(sub =>
                sub
                    .setName('deleteaca')
                    .setDescription('Delete all ACA import threads from the submissions forum')
            )
            .addSubcommand(sub =>
                sub
                    .setName('settemplate')
                    .setDescription('Open the post template modal')
            )
            .addSubcommand(sub =>
                sub
                    .setName('importdictionary')
                    .setDescription('Import dictionary entries from a JSON attachment')
                    .addAttachmentOption(option =>
                        option
                            .setName('file')
                            .setDescription('JSON file to import')
                            .setRequired(true)
                    )
            )
            .addSubcommand(sub =>
                sub
                    .setName('updatesubmissionsstatus')
                    .setDescription('Update the status of all submissions based on their archive status')
            )
            .addSubcommand(sub =>
                sub
                    .setName('reextract')
                    .setDescription('Force re-run LLM extraction for this submission thread')
            )
            .addSubcommand(sub =>
                sub
                    .setName('updaterevisions')
                    .setDescription('Retag references and refresh revision embeds for all submissions')
            )
            .addSubcommand(sub =>
                sub
                    .setName('addthanks')
                    .setDescription('Add thank-you points to a user')
                    .addUserOption(opt =>
                        opt
                            .setName('user')
                            .setDescription('User to receive the points')
                            .setRequired(true)
                    )
                    .addIntegerOption(opt =>
                        opt
                            .setName('amount')
                            .setDescription('Number of points to add')
                            .setMinValue(1)
                    )
                    .addBooleanOption(opt =>
                        opt
                            .setName('add_to_buffer')
                            .setDescription('Also add entries to the 30-day buffer (default: yes)')
                    )
            )
            .addSubcommand(sub =>
                sub
                    .setName('removethanks')
                    .setDescription('Remove thank-you points from a user')
                    .addUserOption(opt =>
                        opt
                            .setName('user')
                            .setDescription('User to remove points from')
                            .setRequired(true)
                    )
                    .addIntegerOption(opt =>
                        opt
                            .setName('amount')
                            .setDescription('Number of points to remove')
                            .setMinValue(1)
                    )
                    .addBooleanOption(opt =>
                        opt
                            .setName('trim_buffer')
                            .setDescription('Also remove entries from the 30-day buffer (default: yes)')
                    )
            )
            .addSubcommand(sub =>
                sub
                    .setName('memberstats')
                    .setDescription('Export member usernames, roles, and join dates as JSON')
            )
            .addSubcommand(sub =>
                sub
                    .setName('listauthors')
                    .setDescription('List archived post authors who are not in the guild')
            )
            .addSubcommand(sub =>
                sub
                    .setName('submissions')
                    .setDescription('Export every submission as a CSV, ordered by creation date')
            )
            .addSubcommand(sub =>
                sub
                    .setName('swapuser')
                    .setDescription('Replace one member with another in submissions and archived posts')
                    .addUserOption(opt =>
                        opt
                            .setName('old_member')
                            .setDescription('Discord account to replace (or use old_name)')
                            .setRequired(false)
                    )
                    .addStringOption(opt =>
                        opt
                            .setName('old_name')
                            .setDescription('Text (non-Discord) author name to replace (or use old_member)')
                            .setRequired(false)
                    )
                    .addUserOption(opt =>
                        opt
                            .setName('new_member')
                            .setDescription('Discord member to use instead (or use new_name)')
                            .setRequired(false)
                    )
                    .addStringOption(opt =>
                        opt
                            .setName('new_name')
                            .setDescription('Text (non-Discord) author name to use instead (or use new_member)')
                            .setRequired(false)
                    )
            )
            .addSubcommand(sub =>
                sub
                    .setName('optimizewdl')
                    .setDescription('Optimize a WDL zip using MCSelector and return the optimized zip')
                    .addAttachmentOption(opt =>
                        opt
                            .setName('zip')
                            .setDescription('Zip containing one or more world downloads')
                            .setRequired(true)
                    )
            )
            .addSubcommand(sub =>
                sub
                    .setName('analyzewdl')
                    .setDescription('Inspect a ZIP for Minecraft worlds and Crea sessions')
                    .addAttachmentOption(opt =>
                        opt
                            .setName('zip')
                            .setDescription('ZIP containing worlds or saved Crea sessions')
                            .setRequired(true)
                    )
            )
            .addSubcommand(sub =>
                sub
                    .setName('optimizeimage')
                    .setDescription('Optimize an image attachment and return the processed PNG')
                    .addAttachmentOption(opt =>
                        opt
                            .setName('image')
                            .setDescription('Image attachment to optimize')
                            .setRequired(true)
                    )
            )
            .addSubcommand(sub =>
                sub
                    .setName('getqueries')
                    .setDescription('Show the last conversational LLM tool calls')
            )

        return data;
    }

    async execute(guildHolder: GuildHolder, interaction: ChatInputCommandInteraction): Promise<void> {
        if (interaction.user.id !== SysAdmin) {
            await replyEphemeral(interaction, 'You are not authorized to use this command.');
            return;
        }

        if (!interaction.inGuild()) {
            await replyEphemeral(interaction, 'This command can only be used in a guild.');
            return;
        }

        const sub = interaction.options.getSubcommand();
        switch (sub) {
            case 'importaca':
                await this.handleImportACA(guildHolder, interaction);
                break;
            case 'importlrs':
                await this.handleImportLRS(guildHolder, interaction);
                break;
            case 'deleteaca':
                await this.handleDeleteACA(guildHolder, interaction);
                break;
            case 'settemplate':
                await this.handleSetTemplate(guildHolder, interaction);
                break;
            case 'importdictionary':
                await this.handleImportDictionary(guildHolder, interaction);
                break;
            case 'updatesubmissionsstatus':
                await this.handleUpdateSubmissionsStatus(guildHolder, interaction);
                break;
            case 'reextract':
                await this.handleReextract(guildHolder, interaction);
                break;
            case 'updaterevisions':
                await this.handleUpdateRevisions(guildHolder, interaction);
                break;
            case 'addthanks':
                await this.handleAddThanks(guildHolder, interaction);
                break;
            case 'removethanks':
                await this.handleRemoveThanks(guildHolder, interaction);
                break;
            case 'memberstats':
                await this.handleMemberStats(guildHolder, interaction);
                break;
            case 'listauthors':
                await this.handleListAuthors(guildHolder, interaction);
                break;
            case 'submissions':
                await this.handleSubmissionsExport(guildHolder, interaction);
                break;
            case 'swapuser':
                await this.handleSwapUser(guildHolder, interaction);
                break;
            case 'optimizewdl':
                await this.handleOptimizeWdl(guildHolder, interaction);
                break;
            case 'analyzewdl':
                await this.handleAnalyzeWdl(guildHolder, interaction);
                break;
            case 'optimizeimage':
                await this.handleOptimizeImage(interaction);
                break;
            case 'getqueries':
                await this.handleGetQueries(guildHolder, interaction);
                break;
            default:
                await replyEphemeral(interaction, 'Unknown subcommand.');
        }
    }

    private async handleGetQueries(guildHolder: GuildHolder, interaction: ChatInputCommandInteraction) {
        const toolUsages = guildHolder.getLastToolUsages();
        if (!toolUsages || toolUsages.length === 0) {
            await replyEphemeral(interaction, 'No tool calls recorded for the last conversational response.');
            return;
        }

        const lines = toolUsages.map((usage, index) => {
            const query = usage.query.trim() || '(no query)';
            return `${index + 1}. ${usage.toolName}: ${truncateStringWithEllipsis(query, 1500)}`;
        });

        const chunks = splitIntoChunks(lines.join('\n'), 1900);
        await interaction.reply({ content: chunks[0], allowedMentions: { parse: [] } });
        for (let i = 1; i < chunks.length; i++) {
            await interaction.followUp({
                content: chunks[i],
                allowedMentions: { parse: [] },
            });
        }
    }

    private async handleImportACA(guildHolder: GuildHolder, interaction: ChatInputCommandInteraction) {
        const channel = interaction.options.getChannel('channel', true);
        if (channel.type !== ChannelType.GuildForum) {
            await replyEphemeral(interaction, 'Please select a forum channel to import from.');
            return;
        }


        const feedback = interaction.channel;
        if (!feedback || !feedback.isSendable()) {
            await replyEphemeral(interaction, 'Cannot send feedback messages in this channel.');
            return;
        }


        await interaction.reply({ content: `Starting ACA import for <#${channel.id}>...` });


        const setStatus = async (status: string) => {
            await Notifier.send('command-output', feedback, status);
        };

        try {
            await importACAChannelTask(guildHolder, channel as ForumChannel, setStatus);
            await setStatus('ACA import complete.');
        } catch (error: any) {
            await interaction.editReply({ content: `Import failed: ${error?.message || 'Unknown error'}` });
        }
    }



    private async handleImportLRS(guildHolder: GuildHolder, interaction: ChatInputCommandInteraction) {
        const channel = interaction.options.getChannel('channel', true);
        if (channel.type !== ChannelType.GuildText) {
            await replyEphemeral(interaction, 'Please select a text channel to import from.');
            return;
        }

        const channelFetched = await guildHolder.getGuild().channels.fetch(channel.id).catch(() => null);
        if (!channelFetched || channelFetched.type !== ChannelType.GuildText) {
            await replyEphemeral(interaction, 'Failed to fetch the specified channel. Please try again.');
            return;
        }


        const feedback = interaction.channel;
        if (!feedback || !feedback.isSendable()) {
            await replyEphemeral(interaction, 'Cannot send feedback messages in this channel.');
            return;
        }


        await interaction.reply({ content: `Starting LRS import for <#${channel.id}>...` });


        const setStatus = async (status: string) => {
            await Notifier.send('command-output', feedback, status);
        };

        try {
            await importLRSChannelTask(guildHolder, channelFetched, setStatus);
            await setStatus('LRS import complete.');
        } catch (error: any) {
            await interaction.editReply({ content: `Import failed: ${error?.message || 'Unknown error'}` });
        }
    }

    private async handleDeleteACA(guildHolder: GuildHolder, interaction: ChatInputCommandInteraction) {
        await interaction.deferReply({ flags: [MessageFlags.Ephemeral] });
        try {
            const deleted = await deleteACAImportThreadsTask(guildHolder, interaction);
            await interaction.editReply({ content: `Deleted ${deleted} ACA import thread${deleted === 1 ? '' : 's'}.` });
        } catch (error: any) {
            await interaction.editReply({ content: `Delete failed: ${error?.message || 'Unknown error'}` });
        }
    }

    private async handleSetTemplate(guildHolder: GuildHolder, interaction: ChatInputCommandInteraction) {
        const modal = new SetTemplateModal().getBuilder(guildHolder);
        await interaction.showModal(modal);
    }

    private async handleImportDictionary(guildHolder: GuildHolder, interaction: ChatInputCommandInteraction) {
        const attachment = interaction.options.getAttachment('file');
        if (!attachment) {
            await replyEphemeral(interaction, 'Attach a JSON file to import.');
            return;
        }

        const dictionaryChannelId = guildHolder.getConfigManager().getConfig(GuildConfigs.DICTIONARY_CHANNEL_ID);
        if (!dictionaryChannelId) {
            await replyEphemeral(interaction, 'Dictionary channel is not configured.');
            return;
        }

        const dictionaryChannel = await guildHolder.getGuild().channels.fetch(dictionaryChannelId).catch(() => null);
        if (!dictionaryChannel || dictionaryChannel.type !== ChannelType.GuildForum) {
            await replyEphemeral(interaction, 'Dictionary channel is not a forum.');
            return;
        }

        await dictionaryChannel.setAvailableTags(mergeForumTags(DICTIONARY_STATUS_TAGS, dictionaryChannel.availableTags)).catch(() => { });

        await interaction.deferReply();

        let payload: unknown;
        try {
            const response = await got(attachment.url, { responseType: 'text' });
            payload = JSON.parse(response.body);
        } catch (e: any) {
            await interaction.editReply(`Failed to load or parse the JSON file: ${e.message || e}`);
            return;
        }

        if (!Array.isArray(payload)) {
            await interaction.editReply('Invalid JSON format. Expected an array of entries.');
            return;
        }

        const { results, created, skipped } = await importDictionaryEntries(guildHolder, dictionaryChannel, payload);

        if (results.length === 0) {
            results.push('No entries were imported.');
        } else {
            results.unshift(`Import complete: created ${created}, skipped ${skipped}.`);
        }

        const chunks = splitIntoChunks(results.join('\n'), 2000);
        if (chunks.length === 0) {
            await interaction.editReply('Import complete.');
            return;
        }

        await interaction.editReply({ content: chunks[0] });
        for (let i = 1; i < chunks.length; i++) {
            await interaction.followUp({ content: chunks[i], flags: MessageFlags.SuppressNotifications });
        }
    }

    private async handleReextract(guildHolder: GuildHolder, interaction: ChatInputCommandInteraction) {
        const channel = interaction.channel;
        if (!channel || !channel.isThread()) {
            await replyEphemeral(interaction, 'Run this inside a submission thread.');
            return;
        }

        await interaction.deferReply({ flags: [MessageFlags.Ephemeral] });

        const submission = await guildHolder.getSubmissionsManager().getSubmission(channel.id);
        if (!submission) {
            await interaction.editReply({ content: 'Submission not found for that thread.' });
            return;
        }

        try {
            const response = await submission.forceLLMExtraction();
            await submission.createRevisionFromExtraction(response, true);
            await interaction.editReply({ content: `Re-extraction complete. New revision created.` });
        } catch (error: any) {
            await interaction.editReply({ content: `Re-extraction failed: ${error?.message || 'Unknown error'}` });
        }
    }


    private async handleUpdateRevisions(guildHolder: GuildHolder, interaction: ChatInputCommandInteraction) {
        await interaction.deferReply({ flags: [MessageFlags.Ephemeral] });

        const { submissionsTouched, revisionsUpdated, errors } = await refreshAllRevisions(guildHolder);

        const errorText = errors > 0 ? ` with ${errors} error${errors === 1 ? '' : 's'} (see logs)` : '';
        await interaction.editReply({ content: `Updated ${revisionsUpdated} revision${revisionsUpdated === 1 ? '' : 's'} across ${submissionsTouched} submission${submissionsTouched === 1 ? '' : 's'}${errorText}.` });
    }

    private async handleUpdateSubmissionsStatus(guildHolder: GuildHolder, interaction: ChatInputCommandInteraction) {
        await interaction.reply('Starting to update status of all submissions. This may take a while depending on the number of submissions. You will be notified when it is complete.');

        await refreshAllSubmissionStatuses(guildHolder, text => interaction.followUp(text));

        await interaction.followUp(`<@${interaction.user.id}> Updating status of all submissions complete!`);
    }

    private async handleAddThanks(guildHolder: GuildHolder, interaction: ChatInputCommandInteraction) {
        const targetUser = interaction.options.getUser('user', true);
        const amount = interaction.options.getInteger('amount') ?? 1;
        const addToBuffer = interaction.options.getBoolean('add_to_buffer') ?? true;

        const channelId = interaction.channel?.id as Snowflake | undefined;
        await guildHolder.getThanksService().addPoints(targetUser, amount, addToBuffer, {
            thankedBy: interaction.user.id as Snowflake,
            channelId: channelId ?? guildHolder.getGuild().id as Snowflake,
            messageId: interaction.id as Snowflake,
        });

        await replyEphemeral(interaction, `Added ${amount} thank-you point${amount === 1 ? '' : 's'} to <@${targetUser.id}>${addToBuffer ? ' (buffer updated).' : '.'}`);
    }

    private async handleRemoveThanks(guildHolder: GuildHolder, interaction: ChatInputCommandInteraction) {
        const targetUser = interaction.options.getUser('user', true);
        const amount = interaction.options.getInteger('amount') ?? 1;
        const trimBuffer = interaction.options.getBoolean('trim_buffer') ?? true;

        const removed = await guildHolder.getThanksService().removePoints(targetUser.id, amount, trimBuffer);
        if (!removed) {
            await replyEphemeral(interaction, `No data found for user <@${targetUser.id}>.`);
            return;
        }
        const { originalTotal, newTotal, removedFromBuffer } = removed;

        await replyEphemeral(
            interaction,
            `Removed ${amount} thank-you point${amount === 1 ? '' : 's'} from <@${targetUser.id}> (total ${originalTotal} → ${newTotal})${trimBuffer ? `. Trimmed ${removedFromBuffer} buffer entr${removedFromBuffer === 1 ? 'y' : 'ies'}.` : '.'}`
        );
    }

    private async handleMemberStats(guildHolder: GuildHolder, interaction: ChatInputCommandInteraction) {
        await interaction.deferReply({ flags: [MessageFlags.Ephemeral] });

        const guild = guildHolder.getGuild();
        let members: Collection<Snowflake, GuildMember>;
        try {
            members = await guild.members.fetch();
        } catch (error: any) {
            await interaction.editReply({ content: `Failed to fetch members: ${error?.message || 'Unknown error'}` });
            return;
        }

        const stats = memberStats(guild.id, members);

        const buffer = Buffer.from(JSON.stringify(stats, null, 2));
        const attachment = new AttachmentBuilder(buffer, { name: `memberstats-${guild.id}.json` });

        await interaction.editReply({
            content: `Exported ${stats.length} member${stats.length === 1 ? '' : 's'}.`,
            files: [attachment]
        });
    }

    private async handleListAuthors(guildHolder: GuildHolder, interaction: ChatInputCommandInteraction) {
        await interaction.deferReply({ flags: [MessageFlags.Ephemeral] });

        const guild = guildHolder.getGuild();

        if (!await hasArchiveChannels(guildHolder)) {
            await interaction.editReply({ content: 'No archive channels configured.' });
            return;
        }

        let report: Awaited<ReturnType<typeof archiveAuthorsReport>>;
        try {
            report = await archiveAuthorsReport(guildHolder);
        } catch (error: any) {
            await interaction.editReply({ content: `Failed to scan archive entries: ${error?.message || 'Unknown error'}` });
            return;
        }

        if (report.authors === 0) {
            await interaction.editReply({ content: `No archived post authors found outside of ${guild.name}.` });
            return;
        }

        const buffer = Buffer.from(report.csv);
        const attachment = new AttachmentBuilder(buffer, { name: `authors-${guild.id}.csv` });

        const summary = `Found ${report.authors} author${report.authors === 1 ? '' : 's'} not in ${guild.name} across ${report.posts} post${report.posts === 1 ? '' : 's'} (scanned ${report.postsScanned} total).`;

        await interaction.editReply({
            content: summary,
            files: [attachment]
        });
    }

    private async handleSubmissionsExport(guildHolder: GuildHolder, interaction: ChatInputCommandInteraction) {
        await interaction.deferReply({ flags: [MessageFlags.Ephemeral] });

        const { csv, rows, errors } = await submissionsReport(guildHolder);

        const buffer = Buffer.from(csv);
        const attachment = new AttachmentBuilder(buffer, { name: `submissions-${guildHolder.getGuild().id}.csv` });

        const errorText = errors > 0 ? ` (${errors} could not be loaded)` : '';
        await interaction.editReply({
            content: `Exported ${rows} submission${rows === 1 ? '' : 's'}${errorText}.`,
            files: [attachment]
        });
    }

    private async handleSwapUser(guildHolder: GuildHolder, interaction: ChatInputCommandInteraction) {
        await interaction.deferReply({ flags: [MessageFlags.Ephemeral] });

        const oldUser = interaction.options.getUser('old_member');
        const oldName = interaction.options.getString('old_name')?.trim() || null;
        const newUser = interaction.options.getUser('new_member');
        const newName = interaction.options.getString('new_name')?.trim() || null;

        if (!!oldUser === !!oldName) {
            await interaction.editReply({ content: 'Provide exactly one of `old_member` or `old_name`.' });
            return;
        }
        if (!!newUser === !!newName) {
            await interaction.editReply({ content: 'Provide exactly one of `new_member` or `new_name`.' });
            return;
        }

        const guild = guildHolder.getGuild();

        let oldAuthor: Author;
        if (oldUser) {
            oldAuthor = await swapAuthorFromUser(guild, oldUser);
        } else {
            oldAuthor = { type: AuthorType.Unknown, username: oldName! };
        }

        let newAuthor: Author;
        if (newUser) {
            const replacement = await swapReplacementFromUser(guild, newUser);
            if (!replacement) {
                await interaction.editReply({ content: `New member <@${newUser.id}> is not currently in this guild.` });
                return;
            }
            newAuthor = replacement;
        } else {
            newAuthor = { type: AuthorType.Unknown, username: newName! };
        }

        if (isSwapTarget(newAuthor, oldAuthor)) {
            await interaction.editReply({ content: 'Old and new users are the same.' });
            return;
        }

        const oldLabel = describeSwapAuthor(oldAuthor);
        const newLabel = describeSwapAuthor(newAuthor);

        let result: SwapUserResult;
        try {
            result = await swapUser(guildHolder, oldAuthor, newAuthor);
        } catch (error: any) {
            console.error('Error swapping users:', error);
            await interaction.editReply({ content: `swapuser failed: ${error?.message || 'Unknown error'}` });
            return;
        }

        await interaction.editReply({
            content:
                `swapuser complete: replaced ${oldLabel} with ${newLabel}.\n` +
                `Submissions: ${result.updatedSubmissions}/${result.scannedSubmissions} updated. ` +
                `Archive posts: ${result.archivePostsUpdated}. Errors: ${result.errors}.`
        });
    }

    private async handleOptimizeWdl(_guildHolder: GuildHolder, interaction: ChatInputCommandInteraction) {
        const attachment = interaction.options.getAttachment('zip', true);
        const nameLower = (attachment.name || '').toLowerCase();
        if (!nameLower.endsWith('.zip')) {
            await replyEphemeral(interaction, 'Please provide a .zip file.');
            return;
        }

        await interaction.deferReply();

        try {
            const { outName, optimizedBuffer, worlds, inputSize } = await optimizeWdlDownload(attachment.url, attachment.id);

            const file = new AttachmentBuilder(optimizedBuffer, { name: outName });
            const worldSummary = worlds.map(w => `${Path.basename(w.path)}: ${w.version || w.error || 'Unknown'}`).join('\n');
            const analysisJson = Buffer.from(JSON.stringify(worlds, null, 2));
            const analysisAttachment = new AttachmentBuilder(analysisJson, { name: 'wdl-analysis.json' });

            const beforeSize = formatDebugSize(inputSize ?? attachment.size);
            const afterSize = formatDebugSize(optimizedBuffer.length);

            await interaction.editReply({
                content: `Optimized WDL created (${outName}).\nSize: ${beforeSize} → ${afterSize}.\n${worldSummary ? `Worlds:\n${worldSummary}` : ''}`,
                files: [file, analysisAttachment]
            });
        } catch (error: any) {
            await interaction.editReply({ content: `Optimization failed: ${error?.message || 'Unknown error'}` });
        }
    }

    private async handleAnalyzeWdl(_guildHolder: GuildHolder, interaction: ChatInputCommandInteraction) {
        const attachment = interaction.options.getAttachment('zip', true);
        const nameLower = (attachment.name || '').toLowerCase();
        if (!nameLower.endsWith('.zip')) {
            await replyEphemeral(interaction, 'Please provide a .zip file.');
            return;
        }

        await interaction.deferReply();

        try {
            const { worlds, sessions } = await analyzeZipDownload(attachment.url, attachment.id);

            const summaryLines = worlds.map((w, idx) => {
                const label = Path.basename(w.path) || `world-${idx + 1}`;
                const details = w.version || w.error || 'Unknown';
                const name = w.levelName ? ` (${w.levelName})` : '';
                return `${label}${name}: ${details}`;
            });

            summaryLines.unshift(...sessions.map((session, index) => `Session ${index + 1} · ${sessionDescription(session)}`));
            const limitedSummary = summaryLines.slice(0, 20).join('\n');
            const truncated = summaryLines.length > 20 ? `\n...and ${summaryLines.length - 20} more` : '';

            const analysisJson = Buffer.from(JSON.stringify(sessions.length ? { worlds, sessions } : worlds, null, 2));
            const analysisAttachment = new AttachmentBuilder(analysisJson, { name: sessions.length ? 'zip-analysis.json' : 'wdl-analysis.json' });

            await interaction.editReply({
                content: `Found ${worlds.length} world${worlds.length === 1 ? '' : 's'} and ${sessions.length} Crea session${sessions.length === 1 ? '' : 's'}.\n${limitedSummary}${truncated}`.slice(0, 2000),
                allowedMentions: { parse: [] },
                files: [analysisAttachment]
            });
        } catch (error: any) {
            await interaction.editReply({ content: `Analysis failed: ${error?.message || 'Unknown error'}` });
        }
    }

    private async handleOptimizeImage(interaction: ChatInputCommandInteraction) {
        const attachment = interaction.options.getAttachment('image', true);
        if (!isLikelyImage(attachment.name, attachment.contentType)) {
            await replyEphemeral(interaction, 'Please provide an image attachment.');
            return;
        }

        await interaction.deferReply();

        try {
            const { outputName, optimizedBuffer, width, height, size } = await optimizeImageDownload(attachment.url, attachment.id, attachment.name);
            const file = new AttachmentBuilder(optimizedBuffer, { name: outputName });

            const sizeKb = (size / 1024).toFixed(1);
            const originalSizeKb = attachment.size ? (attachment.size / 1024).toFixed(1) : null;
            const originalSummary = originalSizeKb ? `Original: ${originalSizeKb} KB.` : '';

            await interaction.editReply({
                content: `Optimized image: ${width}x${height}, ${sizeKb} KB. ${originalSummary}`.trim(),
                files: [file]
            });
        } catch (error: any) {
            await interaction.editReply({ content: `Image optimization failed: ${error?.message || 'Unknown error'}` });
        }
    }
}
