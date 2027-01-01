import { choiceMenu, menuDestination, optionText } from "./PickerPages.js";
import {
    ActionRowBuilder,
    ChannelType,
    Interaction,
    Snowflake,
    StringSelectMenuBuilder,
    StringSelectMenuInteraction,
    StringSelectMenuOptionBuilder,
} from "discord.js";
import { GuildHolder } from "../../GuildHolder.js";
import { Menu } from "../../interface/Menu.js";
import { canEditSubmission, replyEphemeral } from "../../utils/Util.js";
import { GuildConfigs } from "../../config/GuildConfigs.js";
import { SetArchiveChannelMenu } from "./SetArchiveChannelMenu.js";
import { Submission } from "../../submissions/Submission.js";
import { BackToCategoryButton } from "../buttons/BackToCategoryButton.js";
import { withSubmission } from "../../interaction/SubmissionGuard.js";
import { CustomIds } from "../CustomIds.js";

export class SetArchiveCategoryMenu implements Menu {
    readonly customId = CustomIds.setArchiveCategoryMenu;

    getID(): string {
        return this.customId.id;
    }

    async getBuilder(guildHolder: GuildHolder, page = 0): Promise<StringSelectMenuBuilder> {
        const channels = await guildHolder.getGuild().channels.fetch();
        const currentCategories = guildHolder.getConfigManager().getConfig(GuildConfigs.ARCHIVE_CATEGORY_IDS) as Snowflake[];
        // const categoryChannels = channels.filter(channel => {
        //     return channel && channel.type === ChannelType.GuildCategory && currentCategories.includes(channel.id)
        // }) as unknown as Collection<Snowflake, CategoryChannel>;

        const categoryChannels = channels
            .filter((channel) => {
                return channel && channel.type === ChannelType.GuildCategory && currentCategories.includes(channel.id);
            })
            .map((channel) => {
                if (!channel || channel.type !== ChannelType.GuildCategory) {
                    throw new Error("Channel not found");
                }
                return {
                    id: channel.id,
                    name: channel.name,
                    position: channel.position,
                };
            });

        // sort by position
        categoryChannels.sort((a, b) => a.position - b.position);

        const menu = new StringSelectMenuBuilder()
            .setCustomId(this.customId.write())
            .setMinValues(1)
            .setMaxValues(1)
            .setPlaceholder("Select archive category");
        return choiceMenu(
            menu,
            categoryChannels,
            (channel) => {
                const categoryChannels = channels
                    .filter((channel2) => {
                        return channel2 && channel2.type === ChannelType.GuildForum && channel2.parentId === channel.id;
                    })
                    .map((channel) => {
                        if (!channel || channel.type !== ChannelType.GuildForum) {
                            throw new Error("Channel not found");
                        }
                        return {
                            id: channel.id,
                            name: channel.name,
                            topic: channel.topic || "",
                            position: channel.position,
                        };
                    });
                // sort by position
                categoryChannels.sort((a, b) => a.position - b.position);

                const description = categoryChannels.map((c) => `#${c.name}`).join(", ") || "No forum channels in this category";
                return new StringSelectMenuOptionBuilder()
                    .setLabel(optionText(channel.name))
                    .setValue(channel.id)
                    .setDescription(optionText(description));
            },
            page
        );
    }

    async execute(guildHolder: GuildHolder, interaction: StringSelectMenuInteraction): Promise<void> {
        const submission = await withSubmission(guildHolder, interaction, canEditSubmission);
        if (!submission) return;

        const destination = menuDestination(interaction.values[0]);
        if (destination) {
            const menu = await this.getBuilder(guildHolder, destination.page);
            await interaction.update({ components: [new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(menu)] });
            return;
        }
        const newCategory = interaction.values[0];
        const row = new ActionRowBuilder().addComponents(
            await new SetArchiveChannelMenu().getBuilder(guildHolder, newCategory, submission)
        );

        const row2 = new ActionRowBuilder().addComponents(new BackToCategoryButton().getBuilder());
        await interaction.update({
            content: `**Which channel in <#${newCategory}>?**`,
            components: [row as any, row2 as any],
        });
    }

    public static async sendArchiveCategorySelector(submission: Submission, interaction: Interaction) {
        const categories = submission.getGuildHolder().getConfigManager().getConfig(GuildConfigs.ARCHIVE_CATEGORY_IDS);
        if (categories.length === 0) {
            return await replyEphemeral(
                interaction,
                `No archive categories have been set for this server. Please set them using \`/mwa setarchives\` command.`
            );
        }

        if (categories.length === 1) {
            const categoryId = categories[0];
            const row = new ActionRowBuilder().addComponents(
                await new SetArchiveChannelMenu().getBuilder(submission.getGuildHolder(), categoryId, submission)
            );
            return await replyEphemeral(interaction, `**Where should it go?**`, {
                components: [row],
            });
        } else {
            const row = new ActionRowBuilder().addComponents(
                await new SetArchiveCategoryMenu().getBuilder(submission.getGuildHolder())
            );
            return await replyEphemeral(interaction, `**Which category fits?**`, {
                components: [row as any],
            });
        }
    }
}
