import { ActionRowBuilder, Channel, EmbedBuilder, Message, MessageFlags } from "discord.js";
import { Submission } from "../submissions/Submission.js";
import { Revision } from "../submissions/Revision.js";
import { EditSubmissionButton } from "../components/buttons/EditSubmissionButton.js";
import { MakeRevisionCurrentButton } from "../components/buttons/MakeRevisionCurrentButton.js";
import { SubmissionConfigs } from "../submissions/SubmissionConfigs.js";
import { getAuthorsString, splitIntoChunks } from "../utils/Util.js";
import { postToMarkdown } from "../utils/MarkdownUtils.js";
import { transformOutputWithReferencesForDiscord } from "../utils/ReferenceUtils.js";
import { Notifier } from "../notify/Notifier.js";

export class RevisionEmbed {
    private embeds: EmbedBuilder[];
    private row: ActionRowBuilder;

    constructor(embeds: EmbedBuilder[], row: ActionRowBuilder) {
        this.embeds = embeds;
        this.row = row;
    }

    public getEmbeds(): EmbedBuilder[] {
        return this.embeds;
    }

    public getRow(): ActionRowBuilder {
        return this.row;
    }

    public static async sendRevisionMessages(channel: Channel, submission: Submission, revision: Revision, isCurrent = false): Promise<Message[]> {
        if (!channel.isSendable()) {
            throw new Error('Channel is not sendable');
        }
        const embed = await RevisionEmbed.create(submission, revision, isCurrent);
        const embeds = embed.getEmbeds();
        const row = embed.getRow();
        const messages: Message[] = [];
        for (let i = 0; i < embeds.length; i++) {
            const message = await Notifier.send('revision', channel, {
                embeds: [embeds[i]],
                components: i === embeds.length - 1 ? [row as any] : [],
                flags: [MessageFlags.SuppressNotifications]
            });
            messages.push(message);
        }
        return messages;
    }

    public static async editRevisionMessages(existingMessages: Message[], submission: Submission, revision: Revision, isCurrent = false) {
        const embed = await RevisionEmbed.create(submission, revision, isCurrent);
        const embeds = embed.getEmbeds();

        const row = embed.getRow();
        for (let i = 0; i < existingMessages.length; i++) {
            let embed = embeds[i];
            if (!embed) {
                embed = new EmbedBuilder()
                    .setColor(isCurrent ? '#0099ff' : '#ff9900')
                    .setTitle(`Submission Draft (Part ${i + 1})${isCurrent ? ' (Current)' : ''}`)
                    .setDescription('No continuation')
            }
            await existingMessages[i].edit({
                embeds: [embed],
                components: i === existingMessages.length - 1 ? [row as any] : [],
            });
        }
    }

    /** The draft's embeds (one per message) and the button row on its last message. */
    public static async render(submission: Submission, revision: Revision, isCurrent = false): Promise<{ embeds: EmbedBuilder[]; row: ActionRowBuilder }> {
        const embed = await RevisionEmbed.create(submission, revision, isCurrent);
        return { embeds: embed.getEmbeds(), row: embed.getRow() };
    }

    private static async create(submission: Submission, revision: Revision, isCurrent = false): Promise<RevisionEmbed> {
        // const submissionData = submission.submissionData

        let embeds: EmbedBuilder[] = [];
        if (isCurrent) {
            let description = ''

            // Check name
            const channel = await submission.getSubmissionChannel();
            if (!channel) {
                throw new Error('Submission channel not found');
            }
            submission.getConfigManager().setConfig(SubmissionConfigs.NAME, channel.name);
            description += `## ${submission.getConfigManager().getConfig(SubmissionConfigs.NAME)}\n`;

            const authors = submission.getConfigManager().getConfig(SubmissionConfigs.AUTHORS) || [];
            description += `**Authors:** ${getAuthorsString(authors.filter(a => !a.dontDisplay))}\n`

            const authorsRefs = submission.getConfigManager().getConfig(SubmissionConfigs.AUTHORS_REFERENCES);
            const post = postToMarkdown(revision.records, revision.styles, submission.getGuildHolder().getSchemaStyles());
            const transformed = transformOutputWithReferencesForDiscord(post, revision.references);
            description += `\n${transformed}`;

            const authorsWithReasons = authors.filter(author => author.reason);
            if (authorsWithReasons.length > 0) {
                description += `\n## Acknowledgements\n`;
                authorsWithReasons.forEach(author => {
                    description += `- ${getAuthorsString([author])}: ${transformOutputWithReferencesForDiscord(author.reason || "", authorsRefs)}\n`;
                });
            }

            const chunks = splitIntoChunks(description, 4096);
            embeds = chunks.map((chunk, index) => {
                const embed = new EmbedBuilder()
                embed.setColor(isCurrent ? '#0099ff' : '#ff9900')
                if (index === 0) {
                    embed.setTitle(`Submission Draft${isCurrent ? ' (Current)' : ''}`)
                } else {
                    embed.setTitle(`Submission Draft (Part ${index + 1})${isCurrent ? ' (Current)' : ''}`)
                }
                embed.setDescription(chunk)
                return embed;
            });
    } else {
        const embed = new EmbedBuilder()
            .setColor('#ff9900')
            .setTitle('Submission Draft (Archived)')
            .setDescription('Contents hidden to reduce clutter.')
            .setFooter({
                text: 'Make this revision current to restore it.'
            });
        embeds.push(embed);
    }

        const row = new ActionRowBuilder()
            .addComponents(new EditSubmissionButton().getBuilder())

        if (!isCurrent) {
            row.addComponents(new MakeRevisionCurrentButton().getBuilder())
        }
        //     row.addComponents(await FinalizeButton.getComponent(finalized))
        // }

        return new RevisionEmbed(embeds, row);
    }

}

