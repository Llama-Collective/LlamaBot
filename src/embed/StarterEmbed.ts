import { isFeatureOn } from "../features/Features.js";
import { TestWithCreaButton } from "../components/buttons/TestWithCreaButton.js";
import { ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder, escapeMarkdown } from "discord.js";
import { sessionFileText } from "../crea/SessionAttachment.js";
import { recordLink } from "../crea/CreaRecord.js";
import { Submission } from "../submissions/Submission.js";
import { SubmissionConfigs } from "../submissions/SubmissionConfigs.js";
import { SetArchiveChannelButton } from "../components/buttons/SetArchiveChannelButton.js";
import { SetTagsButton } from "../components/buttons/SetTagsButton.js";
import { SetAttachmentsButton } from "../components/buttons/SetAttachmentsButton.js";
import { SetImagesButton } from "../components/buttons/SetImagesButton.js";
import { RenameButton } from "../components/buttons/RenameButton.js";
import { SetAuthorsButton } from "../components/buttons/SetAuthorsButton.js";
import { getAuthorsString } from "../utils/Util.js";
import { PublishButton } from "../components/buttons/PublishButton.js";
import { SubmissionStatus } from "../submissions/SubmissionStatus.js";
import { draftsInPlace } from "../submissions/RevisionPosting.js";
import { renderPanelSections } from "../submissions/PanelSections.js";
import "../features/featureModules.js";

export class StarterEmbed {
    private embed: EmbedBuilder;
    private row: ActionRowBuilder<ButtonBuilder>;
    /** A second row for testing in Crea: a row holds at most five buttons, and the first can be full. */
    private testRow: ActionRowBuilder<ButtonBuilder> | null;
    /** The rows of the panel's own actions (plan §16.7), between the steps and testing. */
    private panelRows: ActionRowBuilder<ButtonBuilder>[];

    constructor(embed: EmbedBuilder, row: ActionRowBuilder<ButtonBuilder>, testRow: ActionRowBuilder<ButtonBuilder> | null = null, panelRows: ActionRowBuilder<ButtonBuilder>[] = []) {
        this.embed = embed;
        this.row = row;
        this.testRow = testRow;
        this.panelRows = panelRows;
    }

    public getEmbed(): EmbedBuilder {
        return this.embed;
    }

    public getRow(): ActionRowBuilder<ButtonBuilder> {
        return this.row;
    }

    /** Every button row of the panel, in order. */
    public getRows(): ActionRowBuilder<ButtonBuilder>[] {
        return [this.row, ...this.panelRows, ...(this.testRow ? [this.testRow] : [])];
    }

    public static async create(submission: Submission): Promise<StarterEmbed> {
        const configs = submission.getConfigManager();
        const submissionChannel = await submission.getSubmissionChannel();
        if (!submissionChannel) {
            throw new Error('Submission channel not found');
        }
        const authors = configs.getConfig(SubmissionConfigs.AUTHORS);
        const archiveChannelID = configs.getConfig(SubmissionConfigs.ARCHIVE_CHANNEL_ID);
        const tags = configs.getConfig(SubmissionConfigs.TAGS);
        const images = configs.getConfig(SubmissionConfigs.IMAGES);
        const attachments = configs.getConfig(SubmissionConfigs.ATTACHMENTS);
        const endorsers = configs.getConfig(SubmissionConfigs.ENDORSERS);
        const status = configs.getConfig(SubmissionConfigs.STATUS);
        const requiresEndorsements = submission.areEndorsersRequired();
        const requiredEndorsementCount = submission.getRequiredEndorsementsCount();
        const embed = new EmbedBuilder()
        if (status === SubmissionStatus.ACCEPTED) {
            embed.setColor('#00ff00')
        } else if (status === SubmissionStatus.REJECTED) {
            embed.setColor('#ff0000')
        } else if (status === SubmissionStatus.RETRACTED) {
            embed.setColor('#ff8800')
        } else if (configs.getConfig(SubmissionConfigs.ON_HOLD) || configs.getConfig(SubmissionConfigs.IS_LOCKED)) {
            embed.setColor('#ffff00')
        } else {
            embed.setColor('#0099ff')
        }

        embed.setTitle('Submission Status')

        const source = configs.getConfig(SubmissionConfigs.CONVERSATION);
        let description = source
            ? `From [this conversation](https://discord.com/channels/${submissionChannel.guildId}/${source.channelId}/${source.messages[0]}) · requested by <@${source.requestedBy}>`
            : 'Thank you for submitting your work! Before we can publish your submission, the following needs to be completed:'
        description += '\n\n**Submission Progress**\n'

        if (authors !== null) {
            description += `:white_check_mark: Chose authors: ${getAuthorsString(authors.filter(o => !o.dontDisplay))}\n`
            const authorsWithoutDisplay = authors.filter(o => o.dontDisplay);
            if (authorsWithoutDisplay.length > 0) {
                description += `:white_check_mark: Added acknowledgements: ${getAuthorsString(authorsWithoutDisplay)}\n`
            }

        } else {
            description += ':zero: Choose authors\n'
        }

        if (archiveChannelID) {
            description += `:white_check_mark: Chose a channel: <#${archiveChannelID}>\n`
        } else {
            description += ':one: Choose a channel\n'
        }

        if (tags !== null) {
            description += `:white_check_mark: Chose tags: ${tags.length ? tags.map(o => o.name).join(', ') : 'No tags'}\n`
        } else {
            description += ':two: Choose tags\n'
        }

        if (images) {
            description += `:white_check_mark: Chose image attachments: ${images.length ? images.map(o => o.url).join(' , ') : 'No images'}\n`
        } else {
            description += ':three: Choose image attachments\n'
        }

        if (attachments !== null) {
            const files = attachments.map(file => {
                if (file.creaSessions?.length) return `[${escapeMarkdown(file.name)}](${file.url}) · ${sessionFileText(file, true)}`;
                return file.canDownload ? file.url : (file.url ? `[${file.name}](${file.url})` : file.name);
            });
            description += `:white_check_mark: Finalized other attachments: ${files.length ? files.join(' , ') : 'No attachments'}\n`
        } else {
            description += ':four: Finalize other attachments\n'
            if (isFeatureOn(submission.getGuildHolder(), "fileCandidates")) {
                const previews = Object.values(configs.getConfig(SubmissionConfigs.STARTER_ZIPS));
                for (const file of previews.slice(0, 3)) description += `- ${escapeMarkdown(file.name.slice(0, 55))} · ${file.summary}\n`;
                if (previews.length > 3) description += `- ${previews.length - 3} more ZIPs in the file picker\n`;
            }
        }

        if (requiresEndorsements) {
            const endorsementProgress = `${endorsers.length}/${requiredEndorsementCount}`;
            if (endorsers.length >= requiredEndorsementCount) {
                description += `:white_check_mark: Endorsed (${endorsementProgress}): ${endorsers.length ? getAuthorsString(endorsers) : 'No endorsers listed'}\n`
            } else {
                const outstanding = requiredEndorsementCount - endorsers.length;
                description += `:five: Obtain endorsements (${endorsementProgress}, need ${outstanding} more)\n`
            }
        }

        if (status === SubmissionStatus.WAITING) {
            description += `:pray: Waiting for <@${source?.requestedBy ?? submissionChannel.ownerId}> to publish the submission\n`
        } else if (status === SubmissionStatus.ACCEPTED) {
            description += `:tada: Published at ${submission.getConfigManager().getConfig(SubmissionConfigs.POST)?.threadURL}\n`
        } else if (status === SubmissionStatus.REJECTED) {
            description += `:no_entry: The submission was rejected. Reason: ${configs.getConfig(SubmissionConfigs.REJECTION_REASON) || 'No reason provided.'}\n`
        } else if (status === SubmissionStatus.RETRACTED) {
            description += `:x: The submission was retracted from the archive. Reason: ${configs.getConfig(SubmissionConfigs.RETRACTION_REASON) || 'No reason provided.'}\n`
        }

        if (configs.getConfig(SubmissionConfigs.ON_HOLD)) {
            description += `:pause_button: The submission is currently on hold. Reason: ${configs.getConfig(SubmissionConfigs.HOLD_REASON) || 'No reason provided.'}\n`
        }

        if (configs.getConfig(SubmissionConfigs.IS_LOCKED)) {
            description += `:lock: The submission is currently locked from republishing. Reason: ${configs.getConfig(SubmissionConfigs.LOCK_REASON) || 'No reason provided.'}\n`
        }

        // The Crea record's summary (M4): one line, updated in place when the bot reads the record again.
        const creaRecord = TestWithCreaButton.shown(submission.getGuildHolder()) ? configs.getConfig(SubmissionConfigs.CREA_RECORD) : null;
        if (creaRecord !== null && creaRecord.people > 0) {
            description += `:test_tube: Tested in Crea by ${creaRecord.people} ${creaRecord.people === 1 ? 'person' : 'people'} · ${creaRecord.conversations} conversation${creaRecord.conversations === 1 ? '' : 's'}\n`
        }

        // The bot's own features (plan §16.7): a line for what happens next, their lines and their buttons.
        const extras = await renderPanelSections(submission);
        if (extras.headline) description = `**${extras.headline}**\n\n${description}`;
        if (extras.lines.length > 0) description += `\n${extras.lines.join('\n')}\n`;

        description += `\nLast updated: <t:${Math.floor(Date.now() / 1000)}:F>`

        // Link to the latest version of the submission
        const currentRevision = submission.getRevisionsManager().getCurrentRevision();
        if (currentRevision) {
            try {
                // The draft's first message: a draft edited in place keeps its messages, so its id is not the revision's.
                const currentData = draftsInPlace(submission) ? await submission.getRevisionsManager().getRevisionById(currentRevision.id) : null;
                const message = await submissionChannel.messages.fetch(currentData?.messageIds[0] ?? currentRevision.id);
                description += `\n\n[View latest submission draft](${message.url})`
            } catch (e: any) {
                //console.error(`Failed to fetch the latest submission draft: ${currentRevision.id} ${e.message}`);
            }
        }

        // An embed's text holds at most 4,096 characters: with the panel's sections it is cut to fit (without them, as
        // before, a longer one fails and the panel is left as it was).
        embed.setDescription(isFeatureOn(submission.getGuildHolder(), "panel") && description.length > 4096 ? `${description.slice(0, 4093)}…` : description)


        // Post

        const row = new ActionRowBuilder<ButtonBuilder>()
            .addComponents(new SetAuthorsButton().getBuilder(authors !== null))

        if (authors !== null) {
            row.addComponents(new SetArchiveChannelButton().getBuilder(!!archiveChannelID))

            if (archiveChannelID) {
                row.addComponents(new SetTagsButton().getBuilder(tags !== null))

                if (tags !== null) {
                    // Once both are set, images and attachments are changed apart (statement 53).
                    if (attachments !== null && images !== null) row.addComponents(new SetImagesButton().getBuilder());
                    row.addComponents(new SetAttachmentsButton().getBuilder(attachments !== null));
                }
            }
        }

        // The second row: what is done to the whole submission. Rename (statement 53) and Publish, then testing in
        // Crea once the archive turns it on (decision 103) and the submission has a draft to test, and the public
        // record (M4) once anyone has tested it, readable even after a rejection (decision 53).
        const testButtons: ButtonBuilder[] = [];
        if (status !== SubmissionStatus.REJECTED && status !== SubmissionStatus.RETRACTED) testButtons.push(new RenameButton().getBuilder());
        if (submission.isPublishable()) testButtons.push(new PublishButton().getBuilder(status === SubmissionStatus.ACCEPTED));
        if (currentRevision && status !== SubmissionStatus.REJECTED && TestWithCreaButton.shown(submission.getGuildHolder())) testButtons.push(new TestWithCreaButton().getBuilder());
        if (creaRecord !== null && creaRecord.people > 0) testButtons.push(new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel("Tests").setURL(recordLink(creaRecord.id)));
        const testRow = testButtons.length > 0 ? new ActionRowBuilder<ButtonBuilder>().addComponents(testButtons) : null;

        // Discord allows five rows of five: the steps, at most three of panel actions, and testing.
        const panelRows: ActionRowBuilder<ButtonBuilder>[] = [];
        for (let i = 0; i < extras.buttons.length && panelRows.length < 3; i += 5) {
            panelRows.push(new ActionRowBuilder<ButtonBuilder>().addComponents(extras.buttons.slice(i, i + 5)));
        }

        return new StarterEmbed(embed, row, testRow, panelRows);
    }

}
