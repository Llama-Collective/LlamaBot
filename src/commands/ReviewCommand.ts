import { beginTool, type ToolInteraction, type ToolFields } from "../interaction/ToolInput.js";
import { ChatInputCommandInteraction, InteractionContextType, SlashCommandBuilder, SlashCommandSubcommandBuilder } from "discord.js";
import { isFeatureOn, type BotFeature } from "../features/Features.js";
import { canIllustrate, page as renderPage } from "../ui/Design.js";
import { briefPage } from "../review/Brief.js";
import type { GuildHolder } from "../GuildHolder.js";
import { AltTextButton } from "../health/AltTextView.js";
import { healthCommand, tidyCommand } from "../health/HealthReview.js";
import { editorCommand, capacityCommand } from "../review/AssignmentControls.js";
import { showQueue } from "../review/ReviewQueue.js";
import { workloadCommand } from "../review/QueueClaims.js";
import { answerEphemeral } from "../interaction/Reply.js";
import { withSubmission } from "../interaction/SubmissionGuard.js";
import { Command } from "../interface/Command.js";
import { isAdmin, isEditor, isEndorser, isModerator } from "../permissions/Permissions.js";
import { GuildConfigs } from "../config/GuildConfigs.js";
import { collectRows } from "../review/BoardRows.js";
import type { BoardFilter } from "../review/ReviewBoard.js";
import { readGuides } from "../guides/GuideStore.js";
import { SubmissionConfigs } from "../submissions/SubmissionConfigs.js";

/**
 * `/review`: staff tools for reviewing submissions (plan §11.7, §11.3 I). Each subcommand is one entry in subcommands()
 * (its options and its handler), so adding one (`/review queue`, reviewBoard) is adding an entry. Registered only
 * where quietBot or reviewBoard is on (decision 103).
 */

type ReviewSubcommand = {
    readonly name: string;
    readonly feature?: BotFeature;
    /** Describes the subcommand and its options (the name is already set). */
    build(sub: SlashCommandSubcommandBuilder, holder: GuildHolder): SlashCommandSubcommandBuilder;
    run(guildHolder: GuildHolder, interaction: ToolInteraction, options: ToolFields): Promise<void>;
};

/** Editors, moderators and admins review; endorsers and authors do not quieten threads. */
function isStaff(guildHolder: GuildHolder, interaction: ToolInteraction): boolean {
    return isEditor(interaction, guildHolder) || isModerator(interaction) || isAdmin(interaction);
}

/**
 * `/review quiet on|off` in a submission thread (§11.7 "Quiet switches"): a quiet thread keeps only the panel and DMs;
 * subscriber mentions, auto-lookup replies, the Crea suggestion and revision lines are dropped there too.
 */
const quiet: ReviewSubcommand = {
    name: "quiet",
    build: sub => sub
        .setDescription("Quieten this submission thread: only the panel and direct messages remain")
        .addStringOption(option => option.setName("mode").setDescription("On or off").setRequired(true)
            .addChoices({ name: "on", value: "on" }, { name: "off", value: "off" })),
    async run(guildHolder, interaction, options) {
        if (!isFeatureOn(guildHolder, "quietBot")) {
            await answerEphemeral(interaction, "This archive has not turned on the quiet bot, so a thread cannot be quietened.");
            return;
        }
        if (!isStaff(guildHolder, interaction)) {
            await answerEphemeral(interaction, "Only editors, moderators and admins can quieten a thread.");
            return;
        }
        const submission = await withSubmission(guildHolder, interaction, null, { notFound: "Use this in a submission thread." });
        if (!submission) return;
        const on = options.getString("mode", true) === "on";
        const config = submission.getConfigManager();
        if (config.getConfig(SubmissionConfigs.QUIET) === on) {
            await answerEphemeral(interaction, on ? "This thread is already quiet." : "This thread is not quiet.");
            return;
        }
        config.setConfig(SubmissionConfigs.QUIET, on);
        await submission.save();
        await answerEphemeral(interaction, on
            ? "This thread is now quiet: only the panel and direct messages remain."
            : "This thread is no longer quiet.");
    },
};

/**
 * `/review queue` (decision 74): the review board for the person asking, privately, with its filters: everything, what
 * they took part in ("mine": endorsed, assigned, gave feedback or looked), or what nobody has reviewed yet.
 */
const queue: ReviewSubcommand = {
    name: "queue",
    build: (sub, holder) => sub
        .setDescription("What waits on reviewers and editors, oldest first")
        .addStringOption(option => option.setName("filter").setDescription("Which submissions").setRequired(false)
            .addChoices({ name: "all", value: "all" }, { name: "mine", value: "mine" }, { name: "never reviewed", value: "never" },
                ...(isFeatureOn(holder, "editorAssignments") ? [{ name: "assigned to me", value: "assigned" }, { name: "unassigned", value: "unassigned" }] : [])))
        .addStringOption(option => option.setName("category").setDescription("Only this archive channel code").setMaxLength(32))
        .addIntegerOption(option => option.setName("page").setDescription("Page of reviews").setMinValue(1)),
    async run(guildHolder, interaction, options) {
        await showQueue(guildHolder, interaction, {
            filter: (options.getString("filter") ?? "all") as BoardFilter,
            category: options.getString("category")?.trim().toUpperCase(), number: options.getInteger("page") ?? 1,
        });
    },
};

/** `/review digest on|off`: the weekly DM listing what waits on you (§11.6.2 "reminders without noise"). */
const digest: ReviewSubcommand = {
    name: "digest",
    build: sub => sub
        .setDescription("Get a weekly DM of the submissions waiting on you")
        .addStringOption(option => option.setName("mode").setDescription("On or off").setRequired(true)
            .addChoices({ name: "on", value: "on" }, { name: "off", value: "off" })),
    async run(guildHolder, interaction, options) {
        if (!isFeatureOn(guildHolder, "reviewBoard")) {
            await answerEphemeral(interaction, "This archive has not turned on the review board.");
            return;
        }
        if (!isStaff(guildHolder, interaction) && !isEndorser(interaction, guildHolder)) {
            await answerEphemeral(interaction, "The weekly digest is for endorsers, editors, moderators and admins.");
            return;
        }
        const on = options.getString("mode", true) === "on";
        const config = guildHolder.getConfigManager();
        const subscribers = config.getConfig(GuildConfigs.DIGEST_SUBSCRIBERS).filter(id => id !== interaction.user.id);
        config.setConfig(GuildConfigs.DIGEST_SUBSCRIBERS, on ? [...subscribers, interaction.user.id] : subscribers);
        const result = on ? "You will get a weekly DM of the submissions waiting on you. Keep DMs from this server open to receive it."
            : "You will no longer get the weekly digest.";
        if (interaction.deferred) await interaction.editReply({ content: result, components: [] });
        else await answerEphemeral(interaction, result);
    },
};

const alt: ReviewSubcommand = {
    name: "alt",
    feature: "archiveHealth",
    build: sub => sub.setDescription("Review the alt text of this submission's images (authors)"),
    run: (holder, interaction) => new AltTextButton().execute(holder, interaction),
};

const brief: ReviewSubcommand = {
    name: "brief", feature: "reviewBoard",
    build: sub => sub.setDescription("Get oriented with the review queue, current guides and charter"),
    async run(holder, interaction) {
        if (!isStaff(holder, interaction) && !isEndorser(interaction, holder)) {
            return answerEphemeral(interaction, "The review brief is for reviewers and staff.");
        }
        await beginTool(interaction);
        const { rows } = await collectRows(holder);
        const now = Date.now();
        const staff = isStaff(holder, interaction);
        const guides = isFeatureOn(holder, "testingGuides") ? await readGuides(holder) : undefined;
        const categories = guides && [...new Set(guides.items.filter(item => item.status === "accepted").map(item => item.scope.category))];
        const view = briefPage({
            rows, now, viewer: interaction.user.id, assignments: staff && isFeatureOn(holder, "editorAssignments"),
            staffTools: staff && isFeatureOn(holder, "staffAssistant"), guides: categories, charter: guides?.charter,
        });
        await interaction.editReply(await renderPage(view, canIllustrate(interaction.appPermissions)));
    },
};

// Resolve handlers when the bot builds or dispatches a command, after the module graph has loaded.
const subcommands = (): readonly ReviewSubcommand[] => [
    quiet, queue, digest, brief, alt,
    { ...healthCommand, feature: "archiveHealth" },
    { ...tidyCommand, feature: "archiveHealth" },
    { ...editorCommand, feature: "editorAssignments" },
    { ...capacityCommand, feature: "editorAssignments" },
    { ...workloadCommand, feature: "editorAssignments" },
];

export class ReviewCommand implements Command {
    usesThreadQueue(interaction: ChatInputCommandInteraction) {
        return ["editor", "alt", "quiet"].includes(interaction.options.getSubcommand());
    }

    getID(): string {
        return "review";
    }

    isAvailable(guildHolder: GuildHolder): boolean {
        return isFeatureOn(guildHolder, "quietBot") || isFeatureOn(guildHolder, "reviewBoard");
    }

    getBuilder(holder: GuildHolder): SlashCommandBuilder {
        const builder = new SlashCommandBuilder()
            .setName(this.getID())
            .setDescription("Tools for reviewing submissions")
            .setContexts(InteractionContextType.Guild);
        for (const subcommand of subcommands()) {
            if (subcommand.feature && !isFeatureOn(holder, subcommand.feature)) continue;
            builder.addSubcommand(sub => subcommand.build(sub.setName(subcommand.name), holder));
        }
        return builder;
    }

    async execute(guildHolder: GuildHolder, interaction: ChatInputCommandInteraction): Promise<void> {
        return this.run(guildHolder, interaction, interaction.options);
    }

    async run(guildHolder: GuildHolder, interaction: ToolInteraction, options: ToolFields): Promise<void> {
        const name = options.getSubcommand();
        const subcommand = subcommands().find(entry => entry.name === name);
        if (!subcommand || (subcommand.feature && !isFeatureOn(guildHolder, subcommand.feature))) {
            await answerEphemeral(interaction, "Unknown subcommand.");
            return;
        }
        await subcommand.run(guildHolder, interaction, options);
    }
}
