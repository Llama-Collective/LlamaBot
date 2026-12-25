import { ChannelType, type Message } from "discord.js";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { z } from "zod";
import { spendingSummary } from "../../agent/AgentBudget.js";
import { sendToCrea } from "../../crea/CreaClient.js";
import { signMessage } from "../../crea/CreaGrant.js";
import { testingEnabled } from "../../crea/TestingCredits.js";
import { TESTING_FOLDER } from "../../crea/TestingFolder.js";
import type { GuildHolder } from "../../GuildHolder.js";
import { Notifier } from "../../notify/Notifier.js";
import { listJobs } from "../../staff/Jobs.js";
import { card, clip, count, illustrate } from "../../ui/Design.js";
import { nextPose } from "../../ui/LlamaChoice.js";
import { managedDirectory } from "../../utils/SafePath.js";
import type { SysAdminCommand } from "../SysAdminCommand.js";
import type { SysAdminCommandContext } from "../SysAdminCommandContext.js";

const integer = z.number().int().nonnegative();
const amount = z.number().finite().nonnegative().max(Number.MAX_SAFE_INTEGER);
const report = z.object({
    storage: z.object({ sessions: integer, bytes: integer, high: integer, largest: integer, limit: integer }),
    tabs: integer,
    credits: z.object({ spent: amount, available: amount, allowance: amount }).nullable(),
});
type CreaReport = z.infer<typeof report>;
const n = (value: number) => value.toLocaleString("en-US", { maximumFractionDigits: 2 });
const bytes = (size: number) => {
    const exp = Math.min(5, Math.floor(Math.log(Math.max(1, size)) / Math.log(1024)));
    return n(size / 1024 ** exp) + " " + ["B", "KiB", "MiB", "GiB", "TiB", "PiB"][exp];
};
const percent = (used: number, total: number) => total ? Math.round(used / total * 100) + "%" : "—";
const age = (seconds: number) => {
    const minutes = Math.floor(seconds / 60), hours = Math.floor(minutes / 60);
    return hours >= 24 ? `${Math.floor(hours / 24)}d ${hours % 24}h` : `${hours}h ${minutes % 60}m`;
};

/** Only the selected, already connected archive's own counters. No session IDs,
 * testers, filenames or provider error text belong in this message. */
async function creaUsage(holder: GuildHolder): Promise<CreaReport | "disabled" | "unavailable"> {
    try {
        if (!testingEnabled(holder)) return "disabled";
        const key = holder.getBot().getCreaGrantKey();
        if (!key) return "unavailable";
        const answer = await sendToCrea(signMessage({ kind: "monitor", archive: holder.getGuildId() }, key), 3500);
        return report.parse(answer);
    } catch { return "unavailable"; }
}

/** The host volume and the bot's stored data are distinct. Bound the walk,
 * skip private test files and links, and label partial measurements. */
export async function archiveSize(folder: string, deadline: number) {
    const remaining = [await managedDirectory(folder, false)];
    let size = 0, files = 0, partial = false, scanned = 0;
    while (remaining.length) {
        if (Date.now() >= deadline || scanned >= 80_000) { partial = true; break; }
        const dir = remaining.pop()!;
        try {
            const stream = await fs.opendir(dir);
            for await (const entry of stream) {
                if (++scanned > 80_000 || Date.now() >= deadline) { partial = true; break; }
                if (entry.isSymbolicLink() || entry.name === TESTING_FOLDER) continue;
                const file = path.join(dir, entry.name);
                if (entry.isDirectory()) remaining.push(file);
                else if (entry.isFile()) {
                    const stat = await fs.lstat(file).catch(() => null);
                    if (!stat?.isFile()) { partial = true; continue; }
                    size += stat.size;
                    files++;
                }
            }
        } catch { partial = true; }
    }
    return { size, files, partial };
}

export async function hostUsage() {
    const total = os.totalmem();
    const mem = process.platform === "linux" ? await fs.readFile("/proc/meminfo", "utf8").catch(() => "") : "";
    const available = Number(/^MemAvailable:\s+(\d+)\s+kB/m.exec(mem)?.[1]) * 1024;
    const free = Math.min(total, available || os.freemem());
    const disk = await fs.statfs(process.cwd()).catch(() => null);
    const cpu = os.loadavg();
    return { ram: { total, free, label: available ? "available" : "free" }, process: process.memoryUsage(),
        volume: disk && { total: disk.bsize * disk.blocks, used: disk.bsize * (disk.blocks - disk.bfree), free: disk.bsize * disk.bavail },
        load: cpu, cores: os.availableParallelism(), uptime: process.uptime(), hostUptime: os.uptime() };
}

type ArchiveStats = Awaited<ReturnType<typeof archiveStats>>;
async function archiveStats(holder: GuildHolder, deadline: number) {
    const agent = spendingSummary(holder);
    const jobs = listJobs(holder);
    const repo = holder.getRepositoryManager();
    const [data, crea] = await Promise.all([archiveSize(holder.getGuildFolder(), deadline).catch(() => null), creaUsage(holder)]);
    return { name: clip(holder.getGuild().name.replace(/[\p{Cc}*_`~|@<>\\]/gu, ""), 48) || holder.getGuildId(),
        id: holder.getGuildId(), data, agent: { tokens: agent.tokens, cap: agent.cap }, jobs: jobs.length,
        waiting: jobs.filter(job => job.status === "waiting").length, crea,
        git: repo.getLastPushError() ? "Push failed" : repo.isReady() ? "Ready" : "Starting" };
}

/** One compact embed. Truncation affects the optional breakdown only, never the overall totals. */
export function systemReport(host: Awaited<ReturnType<typeof hostUsage>>, archives: ArchiveStats[], ping: number, now: number) {
    const { ram, volume, process: bot } = host;
    const warnings: string[] = [];
    if (ram.free < ram.total * 0.1) warnings.push("Low memory");
    if (!volume) warnings.push("Disk unavailable");
    else if (volume.free < volume.total * 0.1) warnings.push("Low disk space");
    if (archives.some(a => a.git === "Push failed")) warnings.push("Archive push failed");
    if (archives.some(a => a.agent.cap && a.agent.tokens >= a.agent.cap)) warnings.push("Agent budget reached");
    if (archives.some(a => a.crea === "unavailable")) warnings.push("Crea unavailable");
    const tests = archives.flatMap(a => typeof a.crea === "object" ? [a.crea] : []);
    const credits = tests.flatMap(a => a.credits ? [a.credits] : []);
    const high = tests.reduce((sum, a) => sum + a.storage.high, 0);
    if (high) warnings.push(count(high, "test") + " above the storage warning");
    const total = (read: (a: ArchiveStats) => number) => archives.reduce((sum, a) => sum + read(a), 0);
    const title = archives.length === 1 ? "System · " + archives[0].name : "System · " + count(archives.length, "archive");
    const status = warnings.length ? warnings.join(" · ") : "Online";
    const latency = Number.isFinite(ping) && ping >= 0 ? n(Math.round(ping)) + " ms" : "connecting";
    const embed = card(title, warnings.length ? "waiting" : "teal",
        `**${status}**\nDiscord ${latency} · Bot up ${age(host.uptime)} · Host up ${age(host.hostUptime)}`);
    const add = (name: string, value: string) => embed.addFields({ name, value: clip(value, 1000) });
    add("Memory", `**${bytes(ram.total - ram.free)} / ${bytes(ram.total)}** · ${bytes(ram.free)} ${ram.label}\nBot ${bytes(bot.rss)} resident · ${bytes(bot.heapUsed)} JS heap`);
    add("CPU load · 1 / 5 / 15 min", `${host.load.map(n).join("  /  ")} · ${count(host.cores, "CPU")}`);
    const usage = volume ? `**${bytes(volume.used)} / ${bytes(volume.total)}** (${percent(volume.used, volume.total)}) · ${bytes(volume.free)} free` : "Volume unavailable";
    const partial = archives.some(a => !a.data || a.data.partial);
    add("Storage", usage + `\nBot data ${partial ? "≥ " : ""}${bytes(total(a => a.data?.size ?? 0))}${partial ? " · partial scan" : ""}`);
    const tokens = total(a => a.agent.tokens), cap = total(a => a.agent.cap);
    const spend = credits.reduce((sum, a) => sum + a.spent, 0), left = credits.reduce((sum, a) => sum + a.available, 0);
    add("AI · " + new Date(now).toLocaleString("en-US", { month: "long", timeZone: "UTC" }) + " UTC",
        `Agent **${n(tokens)} / ${n(cap)}** tokens (${percent(tokens, cap)})` +
        (credits.length ? `\nCrea **${n(spend)}** credits used · ${n(left)} available` : ""));
    const testing = (read: (a: CreaReport) => number) => tests.reduce((sum, a) => sum + read(a), 0);
    if (tests.length) add("Crea testing", `${count(testing(a => a.storage.sessions), "session")} · ${count(testing(a => a.tabs), "live tab")} · ${bytes(testing(a => a.storage.bytes))} stored\nLargest ${bytes(Math.max(...tests.map(a => a.storage.largest)))} · ${bytes(tests[0].storage.limit)} limit per submission`);
    add("Jobs", `${total(a => a.jobs)} active · ${total(a => a.waiting)} waiting for input`);
    if (archives.length === 1) add("GitHub", archives[0].git);
    else if (archives.length) {
        const lines = [...archives].sort((a,b) => b.agent.tokens - a.agent.tokens).slice(0, 6).map(a =>
            `**${a.name}** · ${n(a.agent.tokens)} tokens · ${a.git} · \`${a.id}\``);
        add("By agent usage", lines.join("\n"));
    }
    return embed.setFooter({ text: "Sysadmin only · /monitor [server ID] to focus on one archive" }).setTimestamp(now);
}

export class MonitorSysAdminCommand implements SysAdminCommand {
    readonly aliases = ["monitor", "system", "status"];
    private gathering = false;

    async execute(context: SysAdminCommandContext, message: Message, args: string[]): Promise<void> {
        if (message.channel.type !== ChannelType.DM) return;
        if (args.length > 1 || (args.length === 1 && (!/^\d{17,20}$/.test(args[0]) || !context.guilds.has(args[0])))) {
            await Notifier.reply("command-output", message, "Use \`/monitor\` or \`/monitor <server ID>\`. See \`/list\` for connected servers.");
            return;
        }
        if (this.gathering) {
            await Notifier.reply("command-output", message, "I’m already collecting the system report.");
            return;
        }
        this.gathering = true;
        try {
            const selected = args.length ? [context.guilds.get(args[0])!] : [...context.guilds.values()];
            const deadline = Date.now() + 4500;
            const [host, archives] = await Promise.all([hostUsage(), Promise.all(selected.map(holder => archiveStats(holder, deadline)))]);
            const embed = systemReport(host, archives, context.client.ws.ping, Date.now());
            const { embeds, files, allowedMentions } = await illustrate(embed, nextPose("monitor", message), true);
            await Notifier.reply("command-output", message, { embeds, files, allowedMentions });
        } catch {
            await Notifier.reply("command-output", message, "I couldn’t finish the system report. Try again shortly.");
        } finally { this.gathering = false; }
    }
}
