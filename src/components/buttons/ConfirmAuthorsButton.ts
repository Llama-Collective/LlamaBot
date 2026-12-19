import { ButtonBuilder, ButtonInteraction, ButtonStyle, MessageFlags } from "discord.js";
import { editReceipt } from "../../notify/ChangeReplies.js";
import { GuildHolder } from "../../GuildHolder.js";
import { Button } from "../../interface/Button.js";
import { canEditSubmission, getAuthorsString, reclassifyAuthors, replyEphemeral } from "../../utils/Util.js";
import { SubmissionConfigs } from "../../submissions/SubmissionConfigs.js";
import { Author, AuthorType } from "../../submissions/Author.js";
import { SetArchiveCategoryMenu } from "../menus/SetArchiveCategoryMenu.js";
import { withSubmission } from "../../interaction/SubmissionGuard.js";
import { CustomIds } from "../CustomIds.js";

export class ConfirmAuthorsButton implements Button {
    readonly customId = CustomIds.confirmAuthorsButton;

    getID(): string {
        return this.customId.id;
    }

    getBuilder(): ButtonBuilder {
        return new ButtonBuilder()
            .setCustomId(this.customId.write())
            .setLabel('This is correct')
            .setStyle(ButtonStyle.Primary)
    }

    async execute(guildHolder: GuildHolder, interaction: ButtonInteraction): Promise<void> {
        const submission = await withSubmission(guildHolder, interaction, canEditSubmission);
        if (!submission) return;

        if (submission.getConfigManager().getConfig(SubmissionConfigs.AUTHORS) !== null) {
            replyEphemeral(interaction, 'Authors have already been set for this submission.');
            return;
        }

        let currentAuthors: Author[] = await submission.getPotentialAuthorsFromMessageContent();
        currentAuthors = (await reclassifyAuthors(guildHolder, currentAuthors)).filter(author => {
            return author.type !== AuthorType.Unknown
        });
        submission.getConfigManager().setConfig(SubmissionConfigs.AUTHORS, currentAuthors);


        const str = [];
        if (currentAuthors.length) {
            str.push('added ' + getAuthorsString(currentAuthors));
        }

        if (str.length) {
            await interaction.reply(editReceipt(guildHolder, {
                content: `<@${interaction.user.id}> ${str.join(' and ')} to authors`,
                flags: [MessageFlags.SuppressNotifications]
            }));
            await submission.statusUpdated()
        } else {
            await interaction.reply(editReceipt(guildHolder, {
                content: `<@${interaction.user.id}> set zero authors`,
                flags: [MessageFlags.SuppressNotifications]
            }));
        }
        // const blacklist = guildHolder.getConfigManager().getConfig(GuildConfigs.BLACKLISTED_USERS);
        // const blacklistedAuthors = blacklist.filter(entry => {
        //     return currentAuthors.some(b => !b.dontDisplay && areAuthorsSame(b, entry.author));
        // });
        // if (blacklistedAuthors.length > 0) {
        //     const msg = `Warning: The following authors are on the Do-not-archive list:\n` + blacklistedAuthors.map(entry => {
        //         return `- ${getAuthorsString([entry.author])}: ${entry.reason || 'No reason provided'}`;
        //     }).join('\n');
        //     const split = splitIntoChunks(msg, 2000);
        //     for (let i = 0; i < split.length; i++) {
        //         if (!interaction.replied) {
        //             await interaction.reply({
        //                 content: split[0],
        //                 flags: [MessageFlags.SuppressNotifications]
        //             });
        //         } else {
        //             await interaction.followUp({
        //                 content: split[i],
        //                 flags: [MessageFlags.SuppressNotifications]
        //             });
        //         }
        //     }
        // }

        await SetArchiveCategoryMenu.sendArchiveCategorySelector(submission, interaction);
        submission.checkReview();
        await submission.onAuthorsUpdated();
    }

}
