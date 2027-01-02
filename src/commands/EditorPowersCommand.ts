import { currentJob } from "../staff/Jobs.js";
import { RemovalDenied } from "../support/RemovalLimits.js";
import { SlashCommandBuilder, ChatInputCommandInteraction, InteractionContextType, escapeMarkdown, MessageMentionOptions, MessageFlags } from "discord.js";
import { GuildHolder } from "../GuildHolder.js";
import { Command } from "../interface/Command.js";
import { isEditor, isEndorser, isModerator, replyEphemeral } from "../utils/Util.js";
import { SetTemplateModal } from "../components/modals/SetTemplateModal.js";
import { retagEverythingTask } from "../archive/Tasks.js";
import type { PublishCommitMessage } from "../submissions/Publish.js";
import { publishFromInteraction } from "../interaction/PublishSubmission.js";
import { reviewPublication } from "../announce/PublicationReview.js";
import { BODY_MAX, TITLE_MAX } from "../announce/AnnouncementDraft.js";
import { hasTesting } from "../announce/PublishSession.js";
import { isFeatureOn } from "../features/Features.js";
import { clearEndorsements, setReviewHold, isPublished, lockSubmission, rejectSubmission, retractSubmission, unlockSubmission } from "../submissions/SubmissionModeration.js";
import { buildArchiveIndex, closeArchivePosts, closeSubmissionThreads, resolveSubmissionForum } from "../guild/ArchiveMaintenance.js";
import { Notifier } from "../notify/Notifier.js";
import { withSubmission } from "../interaction/SubmissionGuard.js";
import { changeDefer, changeReply } from "../notify/ChangeReplies.js";

/** A user-provided reason as it is shown in a public reply: markdown escaped, or a placeholder when empty. */
function formatReason(reason: string): string {
    return reason ? escapeMarkdown(reason) : 'No reason provided';
}

/** Replies that echo a reason ping only the editor who ran the command, never @everyone, roles or users in the reason. */
function onlyInvoker(interaction: ChatInputCommandInteraction): MessageMentionOptions {
    return { parse: [], users: [interaction.user.id] };
}

export class EditorPowersCommand implements Command {
    usesThreadQueue(interaction: ChatInputCommandInteraction) {
        // The announcement writer saves its draft through the submission queue.
        return interaction.options.getSubcommand() !== "publish";
    }

    getID(): string {
        return "editorpowers";
    }

    getBuilder(guildHolder: GuildHolder): SlashCommandBuilder {
        const review = isFeatureOn(guildHolder, "aiAnnouncements") ||
            (isFeatureOn(guildHolder, "testWithCrea") && isFeatureOn(guildHolder, "publishToCrea"));
        const data = new SlashCommandBuilder()
        data.setName(this.getID())
            .setDescription('Special powers for editors')
            .setContexts(InteractionContextType.Guild)
            .addSubcommand(subcommand =>
                subcommand
                    .setName('clearendorsements')
                    .setDescription('Clear all endorsements from a submission')
            )
            .addSubcommand(subcommand =>
                subcommand
                    .setName('lock')
                    .setDescription('Prevent republishing a submission')
                    .addStringOption(option =>
                        option.setName('reason')
                            .setDescription('Reason for locking the submission')
                            .setRequired(false)
                    )
            )
            .addSubcommand(subcommand =>
                subcommand
                    .setName('unlock')
                    .setDescription('Allow republishing a submission')
            )
            .addSubcommand(subcommand =>
                subcommand
                    .setName('retract')
                    .setDescription('Unarchive/retract a submission')
                    .addStringOption(option =>
                        option.setName('reason')
                            .setDescription('Reason for retracting the submission')
                            .setRequired(false)
                    )
            )
            .addSubcommand(subcommand =>
                subcommand
                    .setName('hold')
                    .setDescription('Hold a submission for review')
                    .addStringOption(option =>
                        option.setName('reason')
                            .setDescription('Reason for holding the submission')
                            .setRequired(false)
                    )
            )
            .addSubcommand(subcommand =>
                subcommand
                    .setName('unhold')
                    .setDescription('Unhold a submission')
            )
            .addSubcommand(subcommand =>
                subcommand
                    .setName('reject')
                    .setDescription('Reject a submission permanently')
                    .addStringOption(option =>
                        option.setName('reason')
                            .setDescription('Reason for rejecting the submission')
                            .setRequired(false)
                    )
            )
            .addSubcommand(subcommand =>
                subcommand
                    .setName('publish')
                    .setDescription('Publish a submission directly')
                    .addStringOption(option => {
                        option.setName('message').setDescription('One line summary of changes made');
                        return review ? option.setMaxLength(TITLE_MAX) : option;
                    })
                    .addStringOption(option => {
                        option.setName('details').setDescription('Optional detailed description of changes made');
                        return review ? option.setMaxLength(BODY_MAX) : option;
                    })
                    .addBooleanOption(option =>
                        option.setName('images')
                            .setDescription('Reprocess images during publishing')
                    )
                    .addBooleanOption(option =>
                        option.setName('refresh')
                            .setDescription('Force remaking the post thread entirely')
                    )
                    .addBooleanOption(option =>
                        option.setName('silent')
                            .setDescription('Publish without notifications')
                    )
            )
            .addSubcommand(subcommand =>
                subcommand
                    .setName('announce')
                    .setDescription('Announce a submission to subscribed users')
            )
            .addSubcommand(subcommand =>
                subcommand
                    .setName('closeposts')
                    .setDescription('Close all open threads in the archive')
            )
            .addSubcommand(subcommand =>
                subcommand
                    .setName('closesubmissions')
                    .setDescription('Close all open threads in submissions')
            )
            .addSubcommand(subcommand =>
                subcommand
                    .setName('makeindex')
                    .setDescription('Make an index of all archive channels')
            )
            .addSubcommand(subcommand =>
                subcommand
                    .setName('settemplate')
                    .setDescription('Set the post template for the archive')
            )
            .addSubcommand(subcommand =>
                subcommand
                    .setName('forceretag')
                    .setDescription('Force retagging of all archive and dictionary entries')
            );

        return data;
    }

    async execute(guildHolder: GuildHolder, interaction: ChatInputCommandInteraction): Promise<void> {
        if (
            !interaction.inGuild()
        ) {
            replyEphemeral(interaction, 'This command can only be used in a guild.')
            return;
        }

        // Check if user has endorse role

        const subcommand = interaction.options.getSubcommand();
        const isPrivileged = isEditor(interaction, guildHolder) || isModerator(interaction);
        if (!isPrivileged && !(subcommand === 'unlock' && isEndorser(interaction, guildHolder))) {
            replyEphemeral(interaction, 'You do not have permission to use this command!');
            return;
        }

        if (subcommand === 'closeposts') {
            await this.closeEverythingPosts(guildHolder, interaction);
            return;
        }

        if (subcommand === 'closesubmissions') {
            await this.closeEverythingSubmissions(guildHolder, interaction);
            return;
        }

        if (subcommand === 'makeindex') {
            await this.makeIndex(guildHolder, interaction);
            return;
        }

        if (subcommand === 'settemplate') {
            await this.setTemplate(guildHolder, interaction);
            return;
        }

        if (subcommand === 'forceretag') {
            await this.forceRetag(guildHolder, interaction);
            return;
        }

        const submission = await withSubmission(guildHolder, interaction, null, { notFound: "You can only use this command in a submission channel." });
        if (!submission) return;

        switch (subcommand) {
            case 'clearendorsements':
                if (!await clearEndorsements(submission)) {
                    replyEphemeral(interaction, 'No endorsements to clear.');
                    return;
                }
                await interaction.reply(changeReply(guildHolder, {
                    content: `<@${interaction.user.id}> has cleared all endorsements from this submission.`,
                }));
                break;
            case 'lock': {
                const reason = interaction.options.getString('reason') || '';
                if (!await lockSubmission(submission, reason)) {
                    replyEphemeral(interaction, 'Submission is already locked.');
                    return;
                }
                await interaction.reply(changeReply(guildHolder, {
                    content: `<@${interaction.user.id}> has locked this submission. Republishing is not allowed. Reason: ${formatReason(reason)}`,
                    allowedMentions: onlyInvoker(interaction),
                }));
                break;
            }
            case 'unlock':
                if (!await unlockSubmission(submission)) {
                    replyEphemeral(interaction, 'Submission is not locked.');
                    return;
                }
                await interaction.reply(changeReply(guildHolder, {
                    content: `<@${interaction.user.id}> has unlocked this submission. Republishing is allowed.`,
                }));
                break;
            case 'hold':
            case 'unhold': {
                await interaction.deferReply({ flags: MessageFlags.Ephemeral });
                const held = subcommand === 'hold';
                const reason = held ? interaction.options.getString('reason') ?? '' : '';
                const receipt = await setReviewHold(submission, interaction.user.id, held, reason);
                await interaction.editReply({ content: receipt, allowedMentions: { parse: [] } });
                break;
            }
            case 'retract': {
                if (!isPublished(submission)) {
                    replyEphemeral(interaction, 'Submission is not archived, cannot retract.');
                    return;
                }
                const reason = interaction.options.getString('reason') || '';

                await interaction.deferReply(changeDefer(guildHolder));

                try {
                    await retractSubmission(submission, reason);
                } catch (e: any) {
                    console.error(e);
                    await interaction.editReply({
                        content: e instanceof RemovalDenied ? e.message : "The retraction could not finish. Check the submission and archive before retrying.",
                    });
                    return;
                }
                await interaction.editReply({
                    content: `<@${interaction.user.id}> has retracted this submission. It is no longer archived. Note that the submission can be re-archived once issues are resolved. Reason: ${formatReason(reason)}`,
                    allowedMentions: onlyInvoker(interaction),
                });

                break;
            }
            case 'reject': {
                const reason = interaction.options.getString('reason') || '';
                if (!await rejectSubmission(submission, reason)) {
                    replyEphemeral(interaction, 'Submission is already archived, cannot reject.');
                    return;
                }
                await interaction.reply(changeReply(guildHolder, {
                    content: `<@${interaction.user.id}> has rejected this submission. It cannot be archived in the future without a new post. Reason: ${formatReason(reason)}`,
                    allowedMentions: onlyInvoker(interaction),
                }));
                break;
            }
            case 'publish':
                if (!submission.isPublishable()) {
                    replyEphemeral(interaction, 'Submission is not publishable yet!');
                    return;
                }
                const commitMessageRaw = interaction.options.getString('message') || undefined;
                const detailedMessageRaw = interaction.options.getString('details') || undefined;
                const silent = interaction.options.getBoolean('silent') ?? undefined;
                const refresh = interaction.options.getBoolean('refresh') || false;
                const reprocessImages = interaction.options.getBoolean('images') || false;

                const messageDetails: PublishCommitMessage = {
                    message: commitMessageRaw,
                    detailedDescription: detailedMessageRaw,
                };

                if (interaction.inCachedGuild() && (isFeatureOn(guildHolder, "aiAnnouncements") || hasTesting(submission))) {
                    await reviewPublication(submission, interaction, interaction.member,
                        {silent, refresh, reprocessImages, details: messageDetails, editorCommand: true});
                    return;
                }
                await submission.run(async () => {
                    if (!submission.isPublishable()) return replyEphemeral(interaction, "Submission is not publishable yet!");
                    await publishFromInteraction(submission, interaction, { silent, refresh, reprocessImages, details: messageDetails });
                }, 1500);
                break;
            case 'announce':
                await interaction.deferReply();
                const channel = await submission.getSubmissionChannel();
                if (!channel) {
                    interaction.editReply('Submission channel not found.');
                    return;
                }
                await submission.sendNotificationsToSubscribers(channel);
                await interaction.editReply('Announcement sent to all subscribed users.');
                break;
            default:
                replyEphemeral(interaction, 'Invalid subcommand. Please use one of the available subcommands.');
                return;
        }
    }

    async setTemplate(guildHolder: GuildHolder, interaction: ChatInputCommandInteraction) {
        const modal = new SetTemplateModal().getBuilder(guildHolder);
        await interaction.showModal(modal);
    }

    async forceRetag(guildHolder: GuildHolder, interaction: ChatInputCommandInteraction) {
        await interaction.reply('Starting retagging of all archive and dictionary entries. This may take a while...');
        await retagEverythingTask(guildHolder).catch(async (e) => {
            await interaction.followUp('Error during retagging: ' + e.message);
        });
        await interaction.followUp('<@' + interaction.user.id + '> Retagging of all archive and dictionary entries completed.');
    }

    async closeEverythingPosts(guildHolder: GuildHolder, interaction: ChatInputCommandInteraction) {
        await interaction.reply('Starting to close all threads. This may take a while depending on the number of open threads. You will be notified when it is complete.');

        await closeArchivePosts(guildHolder);

        await interaction.followUp(`<@${interaction.user.id}> Closing all threads complete!`);
    }

    async closeEverythingSubmissions(guildHolder: GuildHolder, interaction: ChatInputCommandInteraction) {
        const resolved = await resolveSubmissionForum(guildHolder);
        if ('problem' in resolved) {
            await replyEphemeral(interaction, resolved.problem);
            return;
        }

        await interaction.reply('Starting to close all submission channels. This may take a while depending on the number of open submissions. You will be notified when it is complete.');

        await closeSubmissionThreads(guildHolder, resolved.forum);

        await interaction.followUp(`<@${interaction.user.id}> Closing all submissions complete!`);
    }

    async makeIndex(guildHolder: GuildHolder, interaction: ChatInputCommandInteraction) {
        if (!interaction.channel || !interaction.channel.isTextBased() || !interaction.inGuild()) {
            await replyEphemeral(interaction, 'This command can only be used in a text channel.')
            return;
        }

        await interaction.deferReply();

        const chunks = await buildArchiveIndex(guildHolder);

        await interaction.editReply({ content: 'Index created! Please check the channel for the index.' });
        // send chunks
        for (const [index, chunk] of chunks.entries()) {
            currentJob(guildHolder)?.progress("Posting the index", index, chunks.length);
            await Notifier.send("command-output", interaction.channel, { content: chunk, allowedMentions: { parse: [] } });
        }
    }
}
