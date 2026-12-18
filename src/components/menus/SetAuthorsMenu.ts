import { ActionRowBuilder, Interaction, MessageFlags, StringSelectMenuBuilder, StringSelectMenuOptionBuilder, UserSelectMenuBuilder, UserSelectMenuInteraction } from "discord.js";
import { postActivity } from "../../notify/ChangeReplies.js";
import { GuildHolder } from "../../GuildHolder.js";
import { Menu } from "../../interface/Menu.js";
import { areAuthorsSame, canEditSubmission, getAuthorName, getAuthorsString, getDiscordAuthorsFromIDs, reclassifyAuthors, replyEphemeral, replyReplace, truncateStringWithEllipsis } from "../../utils/Util.js";
import { Author, AuthorType, DiscordAuthor } from "../../submissions/Author.js";
import { Submission } from "../../submissions/Submission.js";
import { SubmissionConfigs } from "../../submissions/SubmissionConfigs.js";
import { SetArchiveCategoryMenu } from "./SetArchiveCategoryMenu.js";
import { ConfirmAuthorsButton } from "../buttons/ConfirmAuthorsButton.js";
import { AddAuthorButton } from "../buttons/AddAuthorButton.js";
import { EditAuthorsButton } from "../buttons/EditAuthorsButton.js";
import { withSubmission } from "../../interaction/SubmissionGuard.js";
import { CustomIds } from "../CustomIds.js";

export class SetAuthorsMenu implements Menu {
    readonly customId = CustomIds.setAuthorsMenu;

    getID(): string {
        return this.customId.id;
    }

    public static isAuthorExtra(author: Author): boolean {
        return author.type === AuthorType.Unknown || author.type === AuthorType.DiscordDeleted;
    }

    async getBuilder(guildHolder: GuildHolder, submission: Submission, isExtra: boolean): Promise<UserSelectMenuBuilder | StringSelectMenuBuilder> {
        let currentAuthors = submission.getConfigManager().getConfig(SubmissionConfigs.AUTHORS);

        if (currentAuthors === null) {
            currentAuthors = (isExtra ? [] : await submission.getPotentialAuthorsFromMessageContent())
        }

        if (isExtra) {
            const extraAuthors = currentAuthors.filter(author => {
                return SetAuthorsMenu.isAuthorExtra(author);
            });
            const userSize = extraAuthors.length;
            return new StringSelectMenuBuilder()
                .setCustomId(this.customId.write(true))
                .setMinValues(0)
                .setMaxValues(Math.min(userSize, 25))
                .setPlaceholder('Select authors')
                .setOptions(extraAuthors.map(author => {
                    const opt = new StringSelectMenuOptionBuilder();
                    opt.setLabel(truncateStringWithEllipsis(getAuthorName(author) || 'Unknown Author', 100));
                    opt.setValue(author.username || 'unknown-author');
                    opt.setDefault(extraAuthors.some(a => a.username === author.username));
                    return opt;
                }))
        } else {
            const discordAuthors = currentAuthors.filter(author => {
                return !SetAuthorsMenu.isAuthorExtra(author);
            }) as DiscordAuthor[];
            // get list of users
            const userSize = Math.max(guildHolder.getGuild().members.cache.size, discordAuthors.length);
            return new UserSelectMenuBuilder()
                .setCustomId(this.customId.write(false))
                .setMinValues(0)
                .setMaxValues(Math.min(userSize, 25))
                .setPlaceholder('Select authors')
                .setDefaultUsers(discordAuthors.map(author => author.id || '').filter(id => !!id))
        }
    }

    async execute(guildHolder: GuildHolder, interaction: UserSelectMenuInteraction, isExtra: boolean): Promise<void> {
        if (isExtra) {
            return this.executeExtra(guildHolder, interaction);
        } else {
            return this.executeDiscord(guildHolder, interaction);
        }
    }

    async executeDiscord(guildHolder: GuildHolder, interaction: UserSelectMenuInteraction): Promise<void> {
        const submission = await withSubmission(guildHolder, interaction, canEditSubmission, { denied: "You do not have permission to use this menu!" });
        if (!submission) return;

        await interaction.deferUpdate();

        const configAuthors = submission.getConfigManager().getConfig(SubmissionConfigs.AUTHORS);
        const isFirstTime = configAuthors === null;
        let currentAuthors = configAuthors || [];
        if (isFirstTime) {
            currentAuthors = await submission.getPotentialAuthorsFromMessageContent();
        }
        const newAuthors = await getDiscordAuthorsFromIDs(guildHolder, interaction.values);

        const added: Author[] = [];
        const removed: Author[] = [];
        for (const author of newAuthors) {
            if (isFirstTime || !currentAuthors.some(a => areAuthorsSame(a, author))) {
                added.push(author);
            }
        }

        for (const author of currentAuthors) {
            if (!SetAuthorsMenu.isAuthorExtra(author) && !newAuthors.some(a => areAuthorsSame(a, author))) {
                removed.push(author);
            }
        }

        if (added.length === 0 && removed.length === 0) {
            replyEphemeral(interaction, 'No changes made to authors');
            return;
        }

        if (isFirstTime) {
            currentAuthors = newAuthors;
        } else {
            added.forEach(author => {
                currentAuthors.push(author);
            });
            removed.forEach(author => {
                const index = currentAuthors.findIndex(a => areAuthorsSame(a, author));
                if (index !== -1) {
                    currentAuthors.splice(index, 1);
                }
            });
        }

        currentAuthors = await reclassifyAuthors(guildHolder, currentAuthors);

        submission.getConfigManager().setConfig(SubmissionConfigs.AUTHORS, currentAuthors);

        const str = [];
        if (added.length) {
            str.push('added ' + getAuthorsString(added));
        }
        if (removed.length) {
            str.push('removed ' + getAuthorsString(removed));
        }

        await SetAuthorsMenu.sendAuthorsMenuAndButton(submission, interaction, true);

        if (interaction.channel && interaction.channel.isSendable()) {
            if (str.length) {
                await postActivity(guildHolder, interaction, interaction.channel, {
                    content: `<@${interaction.user.id}> ${str.join(' and ')} to authors`,
                    flags: [MessageFlags.SuppressNotifications]
                });
                await submission.statusUpdated()
            } else {
                await postActivity(guildHolder, interaction, interaction.channel, {
                    content: `<@${interaction.user.id}> did not change authors`,
                    flags: [MessageFlags.SuppressNotifications]
                });
            }
        }

        if (isFirstTime) {
            await SetArchiveCategoryMenu.sendArchiveCategorySelector(submission, interaction);
        }

        submission.checkReview();
        await submission.updateRevisions();
    }


    async executeExtra(guildHolder: GuildHolder, interaction: UserSelectMenuInteraction): Promise<void> {
        const submission = await withSubmission(guildHolder, interaction, canEditSubmission, { denied: "You do not have permission to use this menu!" });
        if (!submission) return;

        const isFirstTime = submission.getConfigManager().getConfig(SubmissionConfigs.AUTHORS) === null;
        const currentAuthors = submission.getConfigManager().getConfig(SubmissionConfigs.AUTHORS) || [];

        const newAuthors = interaction.values.map((name) => {
            const existingAuthor = currentAuthors.find(a => SetAuthorsMenu.isAuthorExtra(a) && a.username === name);
            if (existingAuthor) {
                return existingAuthor;
            }

            const newAuthor: Author = {
                type: AuthorType.Unknown,
                username: name
            }

            return newAuthor;
        }).filter(author => author !== null);

        const added: Author[] = [];
        const removed: Author[] = [];

        for (const author of newAuthors) {
            if (!currentAuthors.some(a => SetAuthorsMenu.isAuthorExtra(a) && a.username === author.username)) {
                added.push(author);
            }
        }

        for (const author of currentAuthors) {
            if (SetAuthorsMenu.isAuthorExtra(author) && !newAuthors.some(a => a.username === author.username)) {
                removed.push(author);
            }
        }

        if (added.length === 0 && removed.length === 0) {
            replyEphemeral(interaction, 'No changes made to authors');
            return;
        }

        added.forEach(author => {
            currentAuthors.push(author);
        });
        removed.forEach(author => {
            const index = currentAuthors.findIndex(a => SetAuthorsMenu.isAuthorExtra(a) && a.username === author.username);
            if (index !== -1) {
                currentAuthors.splice(index, 1);
            }
        });

        submission.getConfigManager().setConfig(SubmissionConfigs.AUTHORS, currentAuthors);

        const str = [];
        if (added.length) {
            str.push('added ' + added.map(a => a.username).join(', '));
        }
        if (removed.length) {
            str.push('removed ' + removed.map(a => a.username).join(', '));
        }

        await SetAuthorsMenu.sendAuthorsMenuAndButton(submission, interaction, true);

        if (interaction.channel && interaction.channel.isSendable()) {
            if (str.length) {
                await postActivity(guildHolder, interaction, interaction.channel, {
                    content: `<@${interaction.user.id}> ${str.join(' and ')} to authors`,
                    flags: [MessageFlags.SuppressNotifications]
                });
                await submission.statusUpdated()
            }
        }

        if (isFirstTime) {
            await SetArchiveCategoryMenu.sendArchiveCategorySelector(submission, interaction);
        }

        submission.checkReview();
        await submission.onAuthorsUpdated();
    }

    public static async sendAuthorsMenuAndButton(submission: Submission, interaction: Interaction, replace: boolean) {
        const guildHolder = submission.getGuildHolder();
        const components = [];
        const row = new ActionRowBuilder()
            .addComponents(await new SetAuthorsMenu().getBuilder(guildHolder, submission, false));
        components.push(row);

        const configAuthors = submission.getConfigManager().getConfig(SubmissionConfigs.AUTHORS);
        const isFirstTime = configAuthors === null;

        let currentAuthors = await reclassifyAuthors(guildHolder, configAuthors || []);
        if (currentAuthors.length > 0) {
            submission.getConfigManager().setConfig(SubmissionConfigs.AUTHORS, currentAuthors);
        }

        const extraAuthors = currentAuthors.filter(author => {
            return this.isAuthorExtra(author);
        });

        if (extraAuthors.length > 0) {
            const row1 = new ActionRowBuilder()
                .addComponents(await new SetAuthorsMenu().getBuilder(guildHolder, submission, true));
            components.push(row1);
        }

        const row2 = new ActionRowBuilder();
        if (isFirstTime) {
            row2.addComponents(new ConfirmAuthorsButton().getBuilder());
        }
        row2.addComponents(new AddAuthorButton().getBuilder());
        if (currentAuthors.length > 0) {
            row2.addComponents(new EditAuthorsButton().getBuilder());
        }
        components.push(row2);
        replyReplace(replace, interaction, `Please select author(s) for the submission. They will also be able to edit this submission.`,
            components
        );
    }

}