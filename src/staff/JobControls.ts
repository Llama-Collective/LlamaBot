import { ButtonStyle, MessageFlags, type ButtonInteraction, type GuildMember, type Message } from "discord.js";
import type { GuildHolder } from "../GuildHolder.js";
import { button, buttons, canIllustrate, count, page, type Page } from "../ui/Design.js";
import type { Button } from "../interface/Button.js";
import { one } from "../components/CustomIds.js";
import { isFeatureOn } from "../features/Features.js";
import { answerEphemeral } from "../interaction/Reply.js";
import { Notifier } from "../notify/Notifier.js";
import { admin, canRead, freshStaff, manager, mayShare } from "./Access.js";
import { findJob, listJobs, type Job } from "./Jobs.js";

export type JobRequest = { action: "list" | "recent" | "mine" | "status" | "stop"; id?: string };

/** Common controls deliberately work during a model outage. Cancellation needs explicit wording. */
export function jobRequest(input: string): JobRequest | null {
    const text = input.trim().toLowerCase().replace(/[.!?]+$/, "").replace(/^(?:please |(?:can|could|would) you (?:please )?)/, "").trim();
    const stop = text.match(/^(?:cancel|stop|abort) (?:the )?(?:job |import )?#?(j[\da-f]{7}|my (?:last |current )?(?:job|import))$/);
    if (stop) return { action: "stop", id: stop[1].startsWith("j") ? stop[1].toUpperCase() : stop[1].endsWith("import") ? "import" : "mine" };
    const detail = text.match(/^(?:(?:show|check) )?(?:job |status (?:of )?(?:job )?|progress (?:of )?(?:job )?)#?(j[\da-f]{7})(?: status)?$/);
    if (detail) return { action: "status", id: detail[1].toUpperCase() };
    if (/^(?:do you have|are there|are you running|are you working on) (?:any )?(?:active |running |current )?(?:jobs|tasks|imports)(?: right now)?$/.test(text) ||
        /^(?:what|which) (?:jobs|tasks|imports) (?:do you (?:have|have running)|are you (?:running|working on|doing))(?: right now)?$/.test(text) ||
        /^(?:(?:show|list|check|see|tell)(?: me)? |what(?:'s| is| are)? )?(?:all |the )?(?:currently )?(?:my )?(?:(?:active|current|running|recent|pending|queued|ongoing) )?(?:jobs|tasks|imports)(?: (?:are |is )?(?:currently )?(?:running|active|in progress|pending|queued)(?: right now)?)?$/.test(text) ||
        /^(?:what(?:'s| is) (?:currently )?running|what are you (?:doing|working on))(?: right now)?$/.test(text)) {
        return { action: text.includes("recent") ? "recent" : /\bmy\b/.test(text) ? "mine" : "list" };
    }
    return null;
}

const PAGE = 4;
const enabled = (holder: GuildHolder) => isFeatureOn(holder, "staffAssistant") || isFeatureOn(holder, "conversationSubmissions");
export const mayStop = (job: Job, member: GuildMember) => job.active && !job.info.atomic && !job.signal.aborted &&
    (!job.info.owner || job.info.owner === member.id || manager(member) || admin(member));

export async function visible(job: Job, member: GuildMember) {
    if (job.info.admin && !admin(member)) return false;
    return !job.info.channel || await canRead(job.holder, member, job.info.channel);
}

const id = one("staff-jobs");
const control = (arg: string, label: string, style?: ButtonStyle) => button(id.write(arg), label, style);
export const openJobs = () => control("open:list:1", "View jobs");

export async function visibleJobs(holder: GuildHolder, member: GuildMember, filter: string, room?:string) {
    const rows: Job[] = [];
    for (const job of listJobs(holder, filter === "recent" || filter.startsWith("J"))) {
        if (filter === "mine" && job.info.owner !== member.id || filter.startsWith("J") && job.id !== filter) continue;
        if (!await visible(job,member)) continue;
        if (room && (job.info.admin || job.info.channel && !await mayShare(holder,job.info.channel,room))) continue;
        rows.push(job);
    }
    return rows;
}

const state = {
    working: "Running", waiting: "Waiting", queued: "Queued", stopping: "Stopping",
    cancelled: "Cancelled", completed: "Finished", failed: "Failed",
};

export function jobPage(jobs: readonly Job[], member: GuildMember, filter: string, index: number, receipt?: string, shared = false): Page {
    const pages = Math.max(1, Math.ceil(jobs.length / PAGE));
    index = Math.min(Math.max(1, index), pages);
    const shown = jobs.slice((index - 1) * PAGE, index * PAGE);
    const single = filter.startsWith("J");
    const title = filter === "recent" ? "Recent jobs" : filter === "mine" ? "Your active jobs" : single ? "Job status" : "Active jobs";
    const control = (value:string,label:string,style?:ButtonStyle) => {
        const argument = shared ? value + (value.startsWith("cancel:") ? ":1" : "") + ":" + member.id : value;
        return button(id.write(argument),label,style);
    };
    const nav = [control(`page:${filter}:${index}`, "Refresh")];
    if (index > 1) nav.push(control(`page:${filter}:${index - 1}`, "Previous"));
    if (index < pages) nav.push(control(`page:${filter}:${index + 1}`, "Next"));
    if (filter !== "list") nav.push(control("page:list:1", "Active"));
    if (filter !== "recent") nav.push(control("page:recent:1", "Recent"));
    if (filter === "list" && pages === 1) nav.splice(1, 0, control("page:mine:1", "Mine"));
    const empty = single ? "This job has expired or is outside your access." : filter === "recent" ? "No recent jobs to show."
        : filter === "mine" ? "You have no active jobs." : "Nothing running right now.";
    return {
        title: shown.length && filter === "list" ? count(jobs.length, "active job") : title, pose: shown.length ? "working" : "rest",
        description: [receipt, !shown.length ? empty : pages > 1 ? `Page ${index} of ${pages}` : ""].filter(Boolean).join("\n"),
        tone: shown.length ? "teal" : "muted",
        sections: shown.map(job => {
            const amount = job.total !== undefined ? `${job.done}/${job.total}` : job.done ? String(job.done) : "";
            const owner = !shared && job.info.owner === member.id ? "You" : job.info.owner ? `<@${job.info.owner}>` : "LlamaBot";
            const place = job.info.channel ? `<#${job.info.channel}>` : "";
            const stage = job.active && job.cancelMode === "locked" ? "Finishing a transaction" : job.active ? job.stage : "";
            const detail = [state[job.status], stage, amount].filter(Boolean).join("  ·  ");
            const meta = [owner, place, `<t:${Math.floor(job.started / 1000)}:R>`, job.id].filter(Boolean).join("  ·  ");
            return {
                label: job.info.kind, text: `${detail}\n-# ${meta}`, divide: true,
                action: mayStop(job, member) ? control(`cancel:${job.id}`, "Cancel", ButtonStyle.Danger) : undefined,
            };
        }),
        footer: shown.some(job => job.active && job.cancelMode === "after") ? "Stopping leaves the current change and completed work in place." : undefined,
        controls: [buttons(...nav)],
    };
}

export async function jobsMessage(holder: GuildHolder, member: GuildMember, filter: string, index: number, receipt?: string, art = false, room?:string) {
    return page(jobPage(await visibleJobs(holder, member, filter, room), member, filter, index, receipt, !!room), art, member.id);
}

/** Show action buttons immediately. The public list is limited to jobs safe to discuss in this room. */
export async function postJobs(holder:GuildHolder, message:Message<true>, member:GuildMember, filter:string, receipt?:string) {
    const me = message.guild.members.me;
    const art = !!me && canIllustrate(message.channel.permissionsFor(me));
    const screen = await jobsMessage(holder,member,filter,1,receipt,art,message.channelId);
    return Notifier.reply("command-output",message,{
        ...screen,flags:[MessageFlags.IsComponentsV2, MessageFlags.SuppressNotifications],
    });
}

/** A precise stop request can end one unambiguous, visible job owned by the requester, even without a model. */
export async function handleJobRequest(holder: GuildHolder, message: Message<true>, request: JobRequest): Promise<void> {
    const member = await freshStaff(holder, message.author.id);
    if (!member || !enabled(holder)) return;
    let filter = request.id ?? request.action;
    let receipt:string|undefined;
    if (request.action === "stop") {
        const mine = request.id === "mine" || request.id === "import";
        const candidates = (await visibleJobs(holder,member,"mine",message.channelId))
            .filter(job => mine ? request.id !== "import" || job.info.kind === "Conversation import" : job.id === request.id);
        const job = candidates.length === 1 ? candidates[0] : undefined;
        if (job && mayStop(job,member)) {
            filter = job.id;
            receipt = job.stop();
        } else if (mine) filter = "mine";
    }
    await postJobs(holder,message,member,filter,receipt);
}

export class StaffJobsButton implements Button<string> {
    readonly customId = id;
    readonly queuesTarget = true;
    getID() { return id.id; }
    getBuilder() { return openJobs(); }

    async execute(holder: GuildHolder, interaction: ButtonInteraction, action: string) {
        if (!enabled(holder)) return answerEphemeral(interaction, "Job controls are turned off.");
        const [verb, filter, raw, owner] = action.split(":");
        if (!/^(?:list|mine|recent|J[0-9A-F]{7})$/.test(filter ?? "") || !["open","page","cancel"].includes(verb)) {
            return answerEphemeral(interaction, "Ask for a fresh job list.");
        }
        const privateMessage = interaction.message.flags.has(MessageFlags.Ephemeral);
        const shared = !privateMessage && verb !== "open";
        if (shared && (owner !== interaction.user.id || interaction.guildId !== holder.getGuildId())) {
            return answerEphemeral(interaction,"These controls belong to the person who asked. Use /llama jobs for your own list.");
        }
        if (verb === "open") await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        else await interaction.deferUpdate();
        const member = await freshStaff(holder, interaction.user.id);
        let result: string | undefined;
        if (!member || !enabled(holder) || shared && !await canRead(holder,member,interaction.channelId)) {
            if (shared) return answerEphemeral(interaction,"Only current staff can manage jobs.");
            await interaction.editReply(await page({ title: "Staff access required", description: "Only current staff can manage jobs.", tone: "warning" }));
            return;
        }
        if (verb === "cancel") {
            const job = findJob(holder, filter);
            result = job && mayStop(job, member) && await visible(job, member) && (!shared || !job.info.admin &&
                (!job.info.channel || await mayShare(holder,job.info.channel,interaction.channelId)))
                ? job.stop() : "That job has finished or cannot be cancelled by you.";
        }
        const view = await jobsMessage(holder, member, verb === "cancel" ? "list" : filter, Number(raw) || 1,
            result, canIllustrate(interaction.appPermissions), shared ? interaction.channelId : undefined);
        await interaction.editReply(view);
    }
}
