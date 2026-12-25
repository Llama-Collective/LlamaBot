import { prepareReviewEdit } from "../../review/ReviewChange.js";
import { authorControl, authorPage, extraAuthor, removedExtraAuthors } from "../AuthorControls.js";
import { navigationButtons, optionText } from "./PickerPages.js";
import { requireLimit, SELECT_OPTIONS } from "../../ui/DiscordLimits.js";
import { buttons } from "../../ui/Design.js";
import {
    ActionRowBuilder,
    StringSelectMenuInteraction,
    Interaction,
    MessageFlags,
    StringSelectMenuBuilder,
    StringSelectMenuOptionBuilder,
    UserSelectMenuBuilder,
    UserSelectMenuInteraction,
} from "discord.js";
import { postActivity } from "../../notify/ChangeReplies.js";
import { GuildHolder } from "../../GuildHolder.js";
import { Menu } from "../../interface/Menu.js";
import {
    areAuthorsSame,
    canEditSubmission,
    getAuthorName,
    getAuthorsString,
    getDiscordAuthorsFromIDs,
    reclassifyAuthors,
    replyEphemeral,
    replyReplace,
} from "../../utils/Util.js";
import type { Author } from "../../submissions/Author.js";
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

    async getBuilder(
        _guildHolder: GuildHolder,
        submission: Submission,
        isExtra: boolean,
        requested = 0,
        authors?: Author[]
    ): Promise<UserSelectMenuBuilder | StringSelectMenuBuilder> {
        const current =
            authors ??
            submission.getConfigManager().getConfig(SubmissionConfigs.AUTHORS) ??
            (await submission.getPotentialAuthorsFromMessageContent());
        const { users, extra } = authorPage(current, requested);
        if (isExtra) {
            requireLimit(extra.length, "There are no additional authors on this page.");
            return new StringSelectMenuBuilder()
                .setCustomId(this.customId.write(true))
                .setMinValues(0)
                .setMaxValues(extra.length)
                .setPlaceholder("Other authors")
                .setOptions(
                    extra.map((person) =>
                        new StringSelectMenuOptionBuilder()
                            .setLabel(optionText(getAuthorName(person), "Unknown author"))
                            .setValue(authorControl(person))
                            .setDefault(true)
                    )
                );
        }
        return new UserSelectMenuBuilder()
            .setCustomId(this.customId.write(false))
            .setMinValues(0)
            .setMaxValues(SELECT_OPTIONS)
            .setPlaceholder("Choose Discord members")
            .setDefaultUsers(users.map((person) => person.id));
    }

    async execute(
        guildHolder: GuildHolder,
        interaction: UserSelectMenuInteraction | StringSelectMenuInteraction,
        isExtra: boolean
    ): Promise<void> {
        if (isExtra && interaction.isStringSelectMenu()) return this.executeExtra(guildHolder, interaction);
        if (!isExtra && interaction.isUserSelectMenu()) return this.executeDiscord(guildHolder, interaction);
        await replyEphemeral(interaction, "Reopen the author picker to choose authors.");
    }

    async executeDiscord(guildHolder: GuildHolder, interaction: UserSelectMenuInteraction): Promise<void> {
        const submission = await withSubmission(guildHolder, interaction, canEditSubmission, {
            denied: "You do not have permission to use this menu!",
        });
        if (!submission) return;

        await interaction.deferUpdate();

        const configAuthors = submission.getConfigManager().getConfig(SubmissionConfigs.AUTHORS);
        const isFirstTime = configAuthors === null;
        let currentAuthors = configAuthors || [];
        if (isFirstTime) {
            currentAuthors = await submission.getPotentialAuthorsFromMessageContent();
        }
        const menu = interaction.component;
        const data = "data" in menu ? menu.data : menu;
        const offered = new Set((data.default_values ?? []).map((user) => user.id));
        const newAuthors = await getDiscordAuthorsFromIDs(guildHolder, interaction.values);
        requireLimit(
            newAuthors.length === new Set(interaction.values).size,
            "I couldn’t find every selected author. Reopen the picker to try again."
        );

        const added: Author[] = [];
        const removed: Author[] = [];
        for (const author of newAuthors) {
            if (!currentAuthors.some((a) => areAuthorsSame(a, author))) {
                added.push(author);
            }
        }

        for (const author of currentAuthors) {
            if (
                "id" in author &&
                offered.has(author.id) &&
                !extraAuthor(author) &&
                !newAuthors.some((a) => areAuthorsSame(a, author))
            ) {
                removed.push(author);
            }
        }

        if (!isFirstTime && added.length === 0 && removed.length === 0) {
            await replyEphemeral(interaction, "The author list is unchanged.");
            return;
        }
        currentAuthors = [...currentAuthors.filter((author) => !removed.includes(author)), ...added];
        currentAuthors = await reclassifyAuthors(guildHolder, currentAuthors);

        const save = prepareReviewEdit(submission, interaction.user.id, "Credits");
        submission.getConfigManager().setConfig(SubmissionConfigs.AUTHORS, currentAuthors);
        await save();

        await SetAuthorsMenu.sendAuthorsMenuAndButton(submission, interaction, true);
        await this.announceChanges(submission, interaction, added, removed);
        if (isFirstTime) {
            await SetArchiveCategoryMenu.sendArchiveCategorySelector(submission, interaction);
        }

        submission.checkReview();
        await submission.refreshDraft();
    }

    async executeExtra(guildHolder: GuildHolder, interaction: StringSelectMenuInteraction): Promise<void> {
        const submission = await withSubmission(guildHolder, interaction, canEditSubmission);
        if (!submission) return;
        const current = submission.getConfigManager().getConfig(SubmissionConfigs.AUTHORS) ?? [];
        const removed = removedExtraAuthors(
            current,
            interaction.component.options.map((item) => item.value),
            interaction.values
        );
        if (!removed.length) {
            await replyEphemeral(interaction, "The author list is unchanged.");
            return;
        }
        await interaction.deferUpdate();
        const save = prepareReviewEdit(submission, interaction.user.id, "Credits");
        submission.getConfigManager().setConfig(
            SubmissionConfigs.AUTHORS,
            current.filter((person) => !removed.includes(person))
        );
        await save();
        await SetAuthorsMenu.sendAuthorsMenuAndButton(submission, interaction, true);
        await this.announceChanges(submission, interaction, [], removed);
        submission.checkReview();
        await submission.onAuthorsUpdated();
    }

    private async announceChanges(
        submission: Submission,
        interaction: UserSelectMenuInteraction | StringSelectMenuInteraction,
        added: Author[],
        removed: Author[]
    ) {
        await submission.statusUpdated();
        const changes = [
            added.length && "added " + getAuthorsString(added),
            removed.length && "removed " + getAuthorsString(removed),
        ].filter(Boolean);
        if (changes.length && interaction.channel?.isSendable()) {
            await postActivity(submission.getGuildHolder(), interaction, interaction.channel, {
                content: `<@${interaction.user.id}> ${changes.join(" and ")} on the author list.`,
                flags: [MessageFlags.SuppressNotifications],
                allowedMentions: { parse: [] },
            });
        }
    }

    public static async sendAuthorsMenuAndButton(
        submission: Submission,
        interaction: Interaction,
        replace: boolean,
        requested = 0
    ) {
        const holder = submission.getGuildHolder();
        const saved = submission.getConfigManager().getConfig(SubmissionConfigs.AUTHORS);
        const current =
            saved === null ? await submission.getPotentialAuthorsFromMessageContent() : await reclassifyAuthors(holder, saved);
        if (saved !== null && current.length) submission.getConfigManager().setConfig(SubmissionConfigs.AUTHORS, current);
        const view = authorPage(current, requested);
        const components = [];
        const menu = new SetAuthorsMenu();
        if (view.page === 0 || view.users.length)
            components.push(
                new ActionRowBuilder().addComponents(await menu.getBuilder(holder, submission, false, view.page, current))
            );
        if (saved !== null && view.extra.length)
            components.push(
                new ActionRowBuilder().addComponents(await menu.getBuilder(holder, submission, true, view.page, current))
            );
        const nav = navigationButtons("credits", view.page, view.pages);
        if (nav.length) components.push(buttons(...nav));
        const actions = [];
        if (saved === null) {
            const confirm = new ConfirmAuthorsButton().getBuilder();
            if (view.pages > 1) confirm.setLabel(`Confirm all ${current.length} authors`);
            actions.push(confirm);
        }
        actions.push(new AddAuthorButton().getBuilder());
        if (saved !== null && current.length) actions.push(new EditAuthorsButton().getBuilder());
        components.push(buttons(...actions));
        const position = view.pages > 1 ? `  ·  ${view.page + 1} of ${view.pages}\nOther pages keep their selections.` : "";
        await replyReplace(replace, interaction, `**Who designed this?**\nAuthors can edit the post.${position}`, components);
    }
}
