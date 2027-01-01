import { staleTags, submissionTags } from "../../guild/ForumTags.js";
import { MAX_APPLIED_TAGS, requireLimit } from "../../ui/DiscordLimits.js";
import { prepareReviewEdit } from "../../review/ReviewChange.js";
import { ActionRowBuilder, ChannelType, Interaction, StringSelectMenuBuilder, StringSelectMenuInteraction, StringSelectMenuOptionBuilder } from "discord.js";
import { editReceipt } from "../../notify/ChangeReplies.js";
import { GuildHolder } from "../../GuildHolder.js";
import { Menu } from "../../interface/Menu.js";
import { canEditSubmission, canSetPrivilegedTags, replyEphemeral, truncateStringWithEllipsis } from "../../utils/Util.js";
import { Submission } from "../../submissions/Submission.js";
import { SubmissionConfigs } from "../../submissions/SubmissionConfigs.js";
import { SetImagesMenu } from "./SetImagesMenu.js";
import { withSubmission } from "../../interaction/SubmissionGuard.js";
import { CustomIds } from "../CustomIds.js";
import { acknowledgeSilently } from "../../interaction/Reply.js";
export class SetTagsMenu implements Menu {
    readonly customId = CustomIds.setTagsMenu;

    getID(): string {
        return this.customId.id;
    }

    async getBuilder(guildHolder: GuildHolder, isMod: boolean, submission: Submission): Promise<StringSelectMenuBuilder> { 
        const archiveChannelId = submission.getConfigManager().getConfig(SubmissionConfigs.ARCHIVE_CHANNEL_ID);
        const channel = await guildHolder.getGuild().channels.fetch(archiveChannelId).catch(() => null);
        requireLimit(channel?.type === ChannelType.GuildForum, "Choose an available archive forum before setting tags.");
        const currentTags = submission.getConfigManager().getConfig(SubmissionConfigs.TAGS) || [];
        const tags = channel.availableTags.filter(tag => {
            return !tag.moderated || isMod || currentTags.some(t => t.id === tag.id);
        })
        if (!tags.length) {
            tags.push({
                id: 'none',
                name: 'No tags available',
                moderated: false,
                emoji: null
            })
        }
        return new StringSelectMenuBuilder()
            .setCustomId(this.customId.write())
            .setMinValues(0)
            .setMaxValues(Math.min(tags.length, MAX_APPLIED_TAGS))
            .setPlaceholder('Select tags')
            .addOptions(
                Array.from(tags).map(tag => {
                    const opt = new StringSelectMenuOptionBuilder().setLabel(truncateStringWithEllipsis(tag.name, 100))
                        .setValue(tag.id)
                        .setDefault(currentTags.some(t => t.id === tag.id))
                    if (tag.emoji?.name) {
                        opt.setEmoji({ name: tag.emoji.name })
                    }
                    return opt
                })
            )
    }

    async execute(guildHolder: GuildHolder, interaction: StringSelectMenuInteraction): Promise<void> {
        const submission = await withSubmission(guildHolder, interaction, canEditSubmission);
        if (!submission) return;

        const config = submission.getConfigManager();
        const archiveChannelId = config.getConfig(SubmissionConfigs.ARCHIVE_CHANNEL_ID);
        const channel = await guildHolder.getGuild().channels.fetch(archiveChannelId).catch(() => null);
        if (!channel || channel.type !== ChannelType.GuildForum) {
            await replyEphemeral(interaction, "Archive channel not found.");
            return;
        }

        const saved = config.getConfig(SubmissionConfigs.TAGS);
        const tagsUnset = saved === null;
        const currentTags = saved ?? [];
        const available = new Map(channel.availableTags.map(tag => [tag.id, tag]));
        const options = interaction.component.options;
        // A whole-list submit would otherwise silently remove another editor's additions.
        const defaults = new Set(options.filter(option => option.default).map(option => option.value));
        const current = new Set(currentTags.filter(tag => available.has(tag.id)).map(tag => tag.id));
        if (archiveChannelId !== config.getConfig(SubmissionConfigs.ARCHIVE_CHANNEL_ID) ||
            options.some(option => option.value !== "none" && available.get(option.value)?.name !== option.label) ||
            defaults.size !== current.size || [...current].some(id => !defaults.has(id))) {
            await replyEphemeral(interaction, staleTags);
            return;
        }
        const result = submissionTags(channel.availableTags, currentTags, interaction.values.filter(id => id !== "none"),
            canSetPrivilegedTags(interaction, submission));
        if (!result.ok) {
            await replyEphemeral(interaction, result.message);
            return;
        }
        const { tags, added, removed } = result;
        const changed = tagsUnset || added.length > 0 || removed.length > 0 ||
            tags.some(tag => currentTags.find(old => old.id === tag.id)?.name !== tag.name);
        if (changed) {
            const save = prepareReviewEdit(submission, interaction.user.id, "Tags");
            config.setConfig(SubmissionConfigs.TAGS, tags);
            const parts = [];
            if (added.length) parts.push("added " + added.join(", "));
            if (removed.length) parts.push("removed " + removed.join(", "));
            try {
                if (parts.length) await interaction.reply(editReceipt(guildHolder, `<@${interaction.user.id}> ${parts.join(" and ")} to tags`));
                else await acknowledgeSilently(interaction);
            } finally {
                await save();
                await submission.statusUpdated();
            }
        } else await acknowledgeSilently(interaction);

        if (tagsUnset) {
            await SetImagesMenu.sendImagesMenuAndButton(submission, interaction);
        }

        submission.checkReview()
    }


    public static async sendTagsMenu(submission: Submission, interaction: Interaction) {
        const guildHolder = submission.getGuildHolder();
        const isMod = canSetPrivilegedTags(interaction, submission);
        const tagsMenu = new SetTagsMenu();
        const menuBuilder = await tagsMenu.getBuilder(guildHolder, isMod, submission);
        const row = new ActionRowBuilder().addComponents(menuBuilder);

        await replyEphemeral(interaction, `**Which tags fit?**`, {
            components: [row as any],
        });
    }
}
