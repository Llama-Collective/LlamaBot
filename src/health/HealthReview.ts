import {
    ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder, MessageFlags, StringSelectMenuBuilder, escapeMarkdown,
    type AnySelectMenuInteraction, type ButtonInteraction, type ChatInputCommandInteraction, type RepliableInteraction,
    type SlashCommandSubcommandBuilder,
} from "discord.js";
import { correctItem } from "../agent/FeedbackDisplay.js";
import { codec } from "../components/CustomIds.js";
import { isFeatureOn } from "../features/Features.js";
import type { GuildHolder } from "../GuildHolder.js";
import { answerEphemeral } from "../interaction/Reply.js";
import type { Button } from "../interface/Button.js";
import type { Menu } from "../interface/Menu.js";
import { isAdmin, isEditor } from "../permissions/Permissions.js";
import { isStaff } from "../review/BoardMessage.js";
import { SubmissionConfigs } from "../submissions/SubmissionConfigs.js";
import { schedulePanelRedraw } from "../submissions/sections/LastLooked.js";
import { HEALTH, requestHealthScan, scanHealth, type HealthState } from "./ArchiveHealth.js";
import { ISSUE_NAMES, tidyText, type IssueKind } from "./HealthRules.js";
import { BATCH_SIZE, decideTidiness } from "./Tidiness.js";

const PER_PAGE = 8;
const CATEGORIES = Object.keys(ISSUE_NAMES) as IssueKind[];

async function allowed(holder: GuildHolder, interaction: RepliableInteraction, edit = false) {
    if (!isFeatureOn(holder, "archiveHealth")) {
        await answerEphemeral(interaction, "Archive health is turned off.");
        return false;
    }
    const permitted = edit ? isEditor(interaction, holder) || isAdmin(interaction) : isStaff(interaction, holder);
    if (!permitted) await answerEphemeral(interaction, edit ? "Editors and admins can review cleanup suggestions." : "Archive health is for staff.");
    return permitted;
}

async function load(holder: GuildHolder, refresh = false): Promise<HealthState | null> {
    const stored = holder.getBotState().getConfig(HEALTH);
    return !refresh && stored ? stored : scanHealth(holder);
}

export const healthCommand = {
    name: "health",
    build: (sub: SlashCommandSubcommandBuilder) => sub.setDescription("Check archived posts, reported problems and links")
        .addStringOption(option => option.setName("show").setDescription("Which issues").addChoices(...CATEGORIES.map(value => ({ name: ISSUE_NAMES[value], value }))))
        .addIntegerOption(option => option.setName("page").setDescription("Page of issues").setMinValue(1))
        .addBooleanOption(option => option.setName("refresh").setDescription("Re-read archived entries. External links are checked daily.")),
    async run(holder: GuildHolder, interaction: ChatInputCommandInteraction) {
        if (!await allowed(holder, interaction)) return;
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        const snapshot = await load(holder, interaction.options.getBoolean("refresh") ?? false);
        if (!snapshot) return void await interaction.editReply("Archive health is turned off.");
        const show = interaction.options.getString("show") as IssueKind | null;
        const page = interaction.options.getInteger("page") ?? 1;
        const issues = snapshot.issues.filter(item => !show || item.kind === show)
            .sort((a, b) => CATEGORIES.indexOf(a.kind) - CATEGORIES.indexOf(b.kind) || (a.at ?? 0) - (b.at ?? 0));
        const shown = issues.slice((page - 1) * PER_PAGE, page * PER_PAGE);
        const lines = shown.map(item => {
            const entry = item.url ? `[${item.code}](${item.url})` : item.code;
            const age = item.at ? ` · <t:${Math.floor(item.at / 1000)}:R>` : "";
            return `**${entry}** · ${ISSUE_NAMES[item.kind]}${age}\n${escapeMarkdown(item.detail).slice(0, 300)}`;
        });
        const pages = Math.max(1, Math.ceil(issues.length / PER_PAGE));
        const embed = new EmbedBuilder().setTitle(show ? ISSUE_NAMES[show] : "Archive health")
            .setDescription(lines.join("\n\n") || (page > pages ? "No more issues on this page." : "No open issues."))
            .setFooter({ text: `${snapshot.entries} entries · Page ${page} of ${pages} · ${snapshot.pending.length} suggestions in /review tidy` });
        const reports = shown.filter(issue => issue.reportId);
        const components: ActionRowBuilder<StringSelectMenuBuilder>[] = [];
        if (reports.length) {
            const menu = new ResolveReportMenu().getBuilder(snapshot.scan);
            for (const report of reports) menu.addOptions({ label: `${report.code} · ${report.detail}`.slice(0, 100), value: `${report.id}:${report.reportId}` });
            components.push(new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(menu));
        }
        await interaction.editReply({ embeds: [embed], components, allowedMentions: { parse: [] } });
    },
};

type Page = { scan: string; offset: number };
const pageCodec = (name: string) => codec<Page>(name, value => [value.scan, String(value.offset)], args =>
    args[0] && /^\d+$/.test(args[1]) && Number.isSafeInteger(Number(args[1])) ? { scan: args[0], offset: Number(args[1]) } : null);

export class ResolveReportMenu implements Menu<Page> {
    readonly queuesTarget = true;
    readonly customId = pageCodec("health-resolve");
    getID() { return this.customId.id; }
    getBuilder(scan: string) {
        return new StringSelectMenuBuilder().setCustomId(this.customId.write({ scan, offset: 0 })).setPlaceholder("Mark a report resolved…");
    }
    async execute(holder: GuildHolder, interaction: AnySelectMenuInteraction, args: Page) {
        if (!await allowed(holder, interaction)) return;
        await interaction.deferUpdate();
        const [id, reportId] = interaction.values[0].split(":");
        const snapshot = holder.getBotState().getConfig(HEALTH);
        const matches = snapshot?.scan === args.scan && snapshot.issues.some(issue => issue.id === id && issue.reportId === reportId);
        const submission = matches && await holder.getSubmissionsManager().getSubmission(id);
        let resolved = false;
        if (submission) {
            await submission.run(async () => {
                if (!isFeatureOn(holder, "archiveHealth")) return;
                const config = submission.getConfigManager();
                const items = config.getConfig(SubmissionConfigs.FEEDBACK);
                if (!items.some(item => item.id === reportId && item.report && item.state === "open")) return;
                config.setConfig(SubmissionConfigs.FEEDBACK, items.map(item => item.id === reportId ? correctItem(item, "resolve", interaction.user.id, Date.now()) : item));
                await submission.save();
                if (isFeatureOn(holder, "panel")) schedulePanelRedraw(submission);
                requestHealthScan(holder);
                resolved = true;
            });
        }
        await interaction.editReply({ content: resolved ? "Report resolved." : "The list changed. Open /review health again.", embeds: [], components: [] });
    }
}

export const tidyCommand = {
    name: "tidy",
    build: (sub: SlashCommandSubcommandBuilder) => sub.setDescription("Review proposed cleanup in small batches")
        .addIntegerOption(option => option.setName("page").setDescription("Page of suggestions").setMinValue(1)),
    async run(holder: GuildHolder, interaction: ChatInputCommandInteraction) {
        if (!await allowed(holder, interaction, true)) return;
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        const state = await load(holder);
        const page = interaction.options.getInteger("page") ?? 1;
        const offset = (page - 1) * BATCH_SIZE;
        const batch = state?.pending.slice(offset, offset + BATCH_SIZE) ?? [];
        if (!state || !batch.length) {
            await interaction.editReply(page > 1 ? "No suggestions on that page." : "No cleanup suggestions pending.");
            return;
        }
        const args = { scan: state.scan, offset };
        const lines = batch.map((change, i) => `${i + 1}. ${tidyText(change)}`);
        const embed = new EmbedBuilder().setTitle("Review archive cleanup").setDescription(lines.join("\n\n"))
            .setFooter({ text: `Page ${page} of ${Math.ceil(state.pending.length / BATCH_SIZE)} · Only an editor can apply these changes` });
        const menu = new TidyMenu().getBuilder(args, lines);
        const row = new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(menu);
        const buttons = new ActionRowBuilder<ButtonBuilder>().addComponents(
            new TidyButton().getBuilder(args, true), new TidyButton().getBuilder(args, false),
        );
        await interaction.editReply({ embeds: [embed], components: [row, buttons], allowedMentions: { parse: [] } });
    },
};

async function decide(holder: GuildHolder, interaction: ButtonInteraction | AnySelectMenuInteraction, args: Page, selected: number[], accept: boolean) {
    if (!await allowed(holder, interaction, true)) return;
    await interaction.deferUpdate();
    const result = await decideTidiness(holder, interaction.user.id, args.scan, args.offset, selected, accept);
    await interaction.editReply({ content: result, embeds: [], components: [], allowedMentions: { parse: [] } });
}

export class TidyMenu implements Menu<Page> {
    readonly queuesTarget = true;
    readonly customId = pageCodec("health-tidy");
    getID() { return this.customId.id; }
    getBuilder(page: Page, lines: string[]) {
        return new StringSelectMenuBuilder().setCustomId(this.customId.write(page)).setPlaceholder("Apply selected changes…")
            .setMaxValues(lines.length).addOptions(lines.map((line, i) => ({ label: line.replaceAll("**", "").slice(0, 100), value: String(i) })));
    }
    async execute(holder: GuildHolder, interaction: AnySelectMenuInteraction, args: Page) {
        await decide(holder, interaction, args, interaction.values.map(Number), true);
    }
}

type Batch = Page & { accept: boolean };
const wholePage = pageCodec("health-batch");
export class TidyButton implements Button<Batch> {
    readonly queuesTarget = true;
    readonly customId = codec<Batch>(wholePage.id, value => [value.scan, String(value.offset), value.accept ? "apply" : "dismiss"], args => {
        const page = wholePage.read(args);
        return page && (args[2] === "apply" || args[2] === "dismiss") ? { ...page, accept: args[2] === "apply" } : null;
    });
    getID() { return this.customId.id; }
    getBuilder(page: Page, accept: boolean) {
        return new ButtonBuilder().setCustomId(this.customId.write({ ...page, accept })).setLabel(accept ? "Apply this page" : "Dismiss this page")
            .setStyle(accept ? ButtonStyle.Success : ButtonStyle.Secondary);
    }
    async execute(holder: GuildHolder, interaction: ButtonInteraction, args: Batch) {
        await decide(holder, interaction, args, Array.from({ length: BATCH_SIZE }, (_, i) => i), args.accept);
    }
}
