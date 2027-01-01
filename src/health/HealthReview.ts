import { button, card, clip, count, silent, type Controls } from "../ui/Design.js";
import { pageBounds, pageControls } from "../ui/Pagination.js";
import { beginTool, type ToolInteraction, type ToolFields } from "../interaction/ToolInput.js";
import {
    ActionRowBuilder, StringSelectMenuBuilder, escapeMarkdown,
    type AnySelectMenuInteraction, type ButtonInteraction, type RepliableInteraction,
    type SlashCommandSubcommandBuilder, type ModalSubmitInteraction,
} from "discord.js";
import { correctItem } from "../agent/FeedbackDisplay.js";
import { bare, codec } from "../components/CustomIds.js";
import { isFeatureOn } from "../features/Features.js";
import type { GuildHolder } from "../GuildHolder.js";
import { answerEphemeral } from "../interaction/Reply.js";
import type { Button } from "../interface/Button.js";
import type { Modal } from "../interface/Modal.js";
import type { Menu } from "../interface/Menu.js";
import { isAdmin, isEditor } from "../permissions/Permissions.js";
import { isStaff } from "../review/BoardMessage.js";
import { SubmissionConfigs } from "../submissions/SubmissionConfigs.js";
import { schedulePanelRedraw } from "../submissions/sections/LastLooked.js";
import { HEALTH, healthQueue, readHealth, requestHealthScan, scanHealth, type HealthState } from "./ArchiveHealth.js";
import { ISSUE_NAMES, type IssueKind } from "./HealthRules.js";
import { BATCH_SIZE } from "./Tidiness.js";
import { openTidy, previewLegacy, tidyButton, tidyId, tidyVersion, tidyVersionForm, tidyVersionId, updateTidy, type TidyControl } from "./TidyReview.js";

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
    const stored = readHealth(holder);
    return !refresh && stored ? stored : scanHealth(holder);
}

export const healthCommand = {
    name: "health",
    build: (sub: SlashCommandSubcommandBuilder) => sub.setDescription("Check archived posts, reported problems and links")
        .addStringOption(option => option.setName("show").setDescription("Which issues").addChoices(...CATEGORIES.map(value => ({ name: ISSUE_NAMES[value], value }))))
        .addIntegerOption(option => option.setName("page").setDescription("Page of issues").setMinValue(1))
        .addBooleanOption(option => option.setName("refresh").setDescription("Re-read archived entries. External links are checked daily.")),
    async run(holder: GuildHolder, interaction: ToolInteraction, options: ToolFields) {
        if (!await allowed(holder, interaction)) return;
        await beginTool(interaction);
        const snapshot = await load(holder, options.getBoolean("refresh") ?? false);
        if (!snapshot) return void await interaction.editReply("Archive health is turned off.");
        const requested = options.getString("show");
        const show = CATEGORIES.find(kind => kind === requested);
        await interaction.editReply(healthView(snapshot, options.getInteger("page") ?? 1, show));
    },
};

type HealthPage = { page: number; show?: IssueKind };
const healthPage = codec<HealthPage>("health-page", request => [String(request.page), request.show ?? ""], args => {
    const show = CATEGORIES.find(kind => kind === args[1]);
    if (args.length !== 2 || !/^[1-9]\d{0,8}$/.test(args[0]) || (args[1] && !show)) return null;
    return { page: Number(args[0]), show };
});

export function healthView(snapshot: HealthState, requested: number, show?: IssueKind, notice?: string) {
    const issues = snapshot.issues.filter(item => !show || item.kind === show)
        .sort((a, b) => CATEGORIES.indexOf(a.kind) - CATEGORIES.indexOf(b.kind) || (a.at ?? 0) - (b.at ?? 0));
    const { page, pages, start, end } = pageBounds(issues.length, PER_PAGE, requested);
    const shown = issues.slice(start, end);
    const lines = shown.map(item => {
        const entry = item.url ? `[${item.code}](${item.url})` : item.code;
        const age = item.at ? ` · <t:${Math.floor(item.at / 1000)}:R>` : "";
        return `**${entry}**${show ? "" : " · " + ISSUE_NAMES[item.kind]}${age}\n${clip(escapeMarkdown(item.detail), 300)}`;
    });
    const title = show ? `${ISSUE_NAMES[show]} · ${issues.length}` : `Archive health · ${count(issues.length, "issue")}`;
    const embed = card(title, issues.length ? "waiting" : "ready", lines.join("\n\n") || "No open issues.")
        .setFooter({ text: `${snapshot.entries} entries · Page ${page} of ${pages} · ${count(snapshot.pending.length, "suggestion")} in /review tidy` });
    const components: Controls[] = [];
    if (snapshot.issues.length || show) {
        const filter = new HealthFilterMenu().getBuilder(snapshot, show);
        components.push(new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(filter));
    }
    components.push(...pageControls(page, pages, page => healthPage.write({ page, show })));
    const reports = shown.filter(issue => issue.reportId);
    if (reports.length) {
        const menu = new ResolveReportMenu().getBuilder(snapshot.scan, start, show);
        for (const report of reports) menu.addOptions({ label: clip(`${report.code} · ${report.detail}`,100), value: `${report.id}:${report.reportId}` });
        components.push(new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(menu));
    }
    return { content: notice ?? null, embeds: [embed], components, allowedMentions: silent };
}

async function browseHealth(holder: GuildHolder, interaction: AnySelectMenuInteraction | ButtonInteraction, { page, show }: HealthPage) {
    if (!await allowed(holder, interaction)) return;
    await interaction.deferUpdate();
    const snapshot = await load(holder);
    if (!snapshot) return void await interaction.editReply({ content: "Archive health is turned off.", embeds: [], components: [] });
    await interaction.editReply(healthView(snapshot, page, show));
}

export class HealthPageButton implements Button<HealthPage> {
    readonly queuesTarget = true;
    readonly customId = healthPage;
    getID() { return this.customId.id; }
    getBuilder(value: HealthPage, label: string) { return button(healthPage.write(value), label); }
    execute(holder: GuildHolder, interaction: ButtonInteraction, value: HealthPage) {
        return browseHealth(holder, interaction, value);
    }
}

export class HealthFilterMenu implements Menu<void> {
    readonly queuesTarget = true;
    readonly customId = bare("health-filter");
    getID() { return this.customId.id; }
    getBuilder(snapshot: HealthState, show?: IssueKind) {
        const menu = new StringSelectMenuBuilder().setCustomId(this.customId.write()).setPlaceholder("Filter issues")
            .addOptions({ label: `All issues (${snapshot.issues.length})`, value: "all", default: !show });
        for (const kind of CATEGORIES) {
            const total = snapshot.issues.filter(issue => issue.kind === kind).length;
            if (total || kind === show) menu.addOptions({ label: `${ISSUE_NAMES[kind]} (${total})`, value: kind, default: kind === show });
        }
        return menu;
    }
    execute(holder: GuildHolder, interaction: AnySelectMenuInteraction) {
        const show = CATEGORIES.find(kind => kind === interaction.values[0]);
        return browseHealth(holder, interaction, { page: 1, show });
    }
}

type Page = { scan: string; offset: number; show?: IssueKind };
const pageCodec = (name: string) => codec<Page>(name, value => [value.scan, String(value.offset), ...(value.show ? [value.show] : [])], args => {
    if (!args[0] || !/^\d+$/.test(args[1]) || !Number.isSafeInteger(Number(args[1]))) return null;
    const show = CATEGORIES.find(kind => kind === args[2]);
    return { scan: args[0], offset: Number(args[1]), ...(show && { show }) };
});

export class ResolveReportMenu implements Menu<Page> {
    readonly queuesTarget = true;
    readonly customId = pageCodec("health-resolve");
    getID() { return this.customId.id; }
    getBuilder(scan: string, offset = 0, show?: IssueKind) {
        return new StringSelectMenuBuilder().setCustomId(this.customId.write({ scan, offset, show })).setPlaceholder("Mark a report resolved…");
    }
    async execute(holder: GuildHolder, interaction: AnySelectMenuInteraction, args: Page) {
        if (!await allowed(holder, interaction)) return;
        await interaction.deferUpdate();
        const [id, reportId] = interaction.values[0].split(":");
        const snapshot = readHealth(holder);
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
        if (resolved) {
            // Keep the cached list navigable during the short delay before the next full scan.
            await healthQueue(holder).run(async () => {
                const current = readHealth(holder);
                if (!current || !isFeatureOn(holder, "archiveHealth")) return;
                const issues = current.issues.filter(issue => issue.id !== id || issue.reportId !== reportId);
                if (issues.length === current.issues.length) return;
                holder.getBotState().setConfig(HEALTH, { ...current, issues });
                await holder.getBotState().saveConfig();
            });
        }
        const current = readHealth(holder);
        if (!current) return void await interaction.editReply({ content: "Archive health is unavailable.", embeds: [], components: [] });
        await interaction.editReply(healthView(current, Math.floor(args.offset / PER_PAGE) + 1, args.show,
            resolved ? "Report resolved." : "The report changed. Here’s the latest list."));
    }
}

export const tidyCommand = {
    name: "tidy",
    build: (sub: SlashCommandSubcommandBuilder) => sub.setDescription("Choose which archive cleanup suggestions to apply or dismiss")
        .addIntegerOption(option => option.setName("page").setDescription("Page of suggestions").setMinValue(1)),
    async run(holder: GuildHolder, interaction: ToolInteraction, options: ToolFields) {
        if (!await allowed(holder, interaction, true)) return;
        await beginTool(interaction);
        const state = await load(holder);
        const page = options.getInteger("page") ?? 1;
        const offset = (page - 1) * BATCH_SIZE;
        if (!state) return void await interaction.editReply("Archive health is turned off.");
        if (page > 1 && offset >= state.pending.length) return void await interaction.editReply("No suggestions on that page.");
        await interaction.editReply(await openTidy(holder, interaction.user.id, state, offset));
    },
};

/** Menus on existing messages can prepare choices but no longer apply them immediately. */
export class TidyMenu implements Menu<Page> {
    readonly queuesTarget = true;
    readonly customId = pageCodec("health-tidy");
    getID() { return this.customId.id; }
    getBuilder(page: Page, lines: string[]) {
        return new StringSelectMenuBuilder().setCustomId(this.customId.write(page)).setPlaceholder("Apply selected changes…")
            .setMaxValues(lines.length).addOptions(lines.map((line, i) => ({ label: clip(line.replaceAll("**", ""),100), value: String(i) })));
    }
    async execute(holder: GuildHolder, interaction: AnySelectMenuInteraction, args: Page) {
        if (!await allowed(holder, interaction, true)) return;
        await interaction.deferUpdate();
        await previewLegacy(holder, interaction, { ...args, action: "apply" }, interaction.values);
    }
}

export class TidyButton implements Button<TidyControl> {
    readonly queuesTarget = true;
    readonly customId = tidyId;
    getID() { return this.customId.id; }
    getBuilder = tidyButton;
    async execute(holder: GuildHolder, interaction: ButtonInteraction, args: TidyControl) {
        if (!await allowed(holder, interaction, true)) return;
        if (args.action === "version") return tidyVersion(holder, interaction, args);
        await interaction.deferUpdate();
        if ("scan" in args) return previewLegacy(holder, interaction, args);
        await updateTidy(holder, interaction, args);
    }
}

type VersionControl = Exclude<TidyControl, { scan: string }>;
export class TidyVersionModal implements Modal<VersionControl> {
    readonly customId = tidyVersionId;
    getID() { return this.customId.id; }
    getBuilder = tidyVersionForm;
    async execute(holder: GuildHolder, interaction: ModalSubmitInteraction, input: VersionControl) {
        if (!await allowed(holder, interaction, true)) return;
        await tidyVersion(holder, interaction, input);
    }
}
