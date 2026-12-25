import { privateQuestion } from "../staff/Assistant.js";
import { preferenceMember, profile, settingsPage } from "../preferences/Preferences.js";
import { InteractionContextType, SlashCommandBuilder, type ChatInputCommandInteraction } from "discord.js";
import { isFeatureOn } from "../features/Features.js";
import type { GuildHolder } from "../GuildHolder.js";
import { beginTool } from "../interaction/ToolInput.js";
import type { Command } from "../interface/Command.js";
import { freshStaff } from "../staff/Access.js";
import { jobsMessage } from "../staff/JobControls.js";
import { staffHome } from "../staff/StaffHome.js";
import { canIllustrate, page } from "../ui/Design.js";

/** Direct, private access in Discord. Mentions remain available from any readable channel. */
export class LlamaCommand implements Command {
    getID() {
        return "llama";
    }
    usesThreadQueue() {
        return false;
    }
    isAvailable(holder: GuildHolder) {
        return isFeatureOn(holder, "staffAssistant") || isFeatureOn(holder, "conversationSubmissions");
    }
    getBuilder(holder: GuildHolder): SlashCommandBuilder {
        const command = new SlashCommandBuilder()
            .setName(this.getID())
            .setContexts(InteractionContextType.Guild)
            .setDescription("Get help with the archive privately");
        if (isFeatureOn(holder, "staffAssistant")) {
            command.addSubcommand((sub) =>
                sub
                    .setName("settings")
                    .setDescription("See your preferences or ask to change them")
                    .addStringOption((option) =>
                        option.setName("request").setDescription("For example, pause my new assignments").setMaxLength(2000)
                    )
            );
            command.addSubcommand((sub) =>
                sub
                    .setName("ask")
                    .setDescription("Ask LlamaBot privately or continue a recent question here")
                    .addStringOption((option) =>
                        option
                            .setName("request")
                            .setDescription("What would you like to do?")
                            .setMaxLength(2000)
                            .setRequired(true)
                    )
            );
            command.addSubcommand((sub) => sub.setName("help").setDescription("Open the staff tools and see what you can ask"));
        }
        command.addSubcommand((sub) =>
            sub
                .setName("jobs")
                .setDescription("Check progress or stop a job")
                .addStringOption((option) =>
                    option
                        .setName("show")
                        .setDescription("Which jobs to list")
                        .addChoices(
                            { name: "Active jobs", value: "list" },
                            { name: "My jobs", value: "mine" },
                            { name: "Recent jobs", value: "recent" }
                        )
                )
                .addStringOption((option) => option.setName("id").setDescription("Open one job by ID").setMaxLength(8))
        );
        return command;
    }
    async execute(holder: GuildHolder, interaction: ChatInputCommandInteraction): Promise<void> {
        await beginTool(interaction);
        const view = interaction.options.getSubcommand();
        if (view === "settings" && isFeatureOn(holder, "staffAssistant") && interaction.guildId === holder.getGuildId()) {
            try {
                const owner = await preferenceMember(holder, interaction.user.id, interaction.channelId);
                const request = interaction.options.getString("request")?.trim();
                if (request) return privateQuestion(holder, interaction, request, true);
                const data = await profile(holder, owner);
                await interaction.editReply(await page(settingsPage(data), canIllustrate(interaction.appPermissions), interaction));
            } catch {
                await interaction.editReply({ content: "I couldn’t read your settings here. Please try again." });
            }
            return;
        }
        const member = await freshStaff(holder, interaction.user.id);
        if (view === "ask" && isFeatureOn(holder, "staffAssistant") && interaction.guildId === holder.getGuildId())
            return privateQuestion(holder, interaction, interaction.options.getString("request", true), !member);
        if (!member || !this.isAvailable(holder) || interaction.guildId !== holder.getGuildId()) {
            await interaction.editReply({ content: "Only current staff can open this view." });
            return;
        }
        const show = canIllustrate(interaction.appPermissions);
        if (view === "jobs") {
            const id = interaction.options.getString("id")?.toUpperCase();
            if (id && !/^J[0-9A-F]{7}$/.test(id)) {
                await interaction.editReply({ content: "Use the eight-character ID shown on the job, including the J." });
                return;
            }
            await interaction.editReply(
                await jobsMessage(holder, member, id ?? interaction.options.getString("show") ?? "list", 1, undefined, show)
            );
        } else if (view === "help" && isFeatureOn(holder, "staffAssistant")) {
            await interaction.editReply(await page(staffHome(holder), show, interaction));
        } else await interaction.editReply({ content: "This tool is off in this archive." });
    }
}
