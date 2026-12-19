import { ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags, type ButtonInteraction, type GuildMember, type Message } from "discord.js";
import type { GuildHolder } from "../GuildHolder.js";
import type { Button } from "../interface/Button.js";
import { one } from "../components/CustomIds.js";
import { isFeatureOn } from "../features/Features.js";
import { answerEphemeral } from "../interaction/Reply.js";
import { Notifier } from "../notify/Notifier.js";
import { admin, canRead, freshStaff, manager, noPings } from "./Access.js";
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
const mayStop = (job: Job, member: GuildMember) => job.active && !job.info.atomic && !job.signal.aborted &&
    (!job.info.owner || job.info.owner === member.id || manager(member) || admin(member));

async function visible(job: Job, member: GuildMember) {
    if (job.info.admin && !admin(member)) return false;
    return !job.info.channel || await canRead(job.holder, member, job.info.channel);
}

function label(job: Job): string {
    const amount = job.total !== undefined ? ` · ${job.done}/${job.total}` : job.done ? ` · ${job.done}` : "";
    const place = job.info.channel ? ` · <#${job.info.channel}>` : "";
    const owner = job.info.owner ? `<@${job.info.owner}>` : "LlamaBot";
    const lock = job.active && job.cancelMode === "locked" ? " · finishing a transaction" : "";
    return `**${job.id} · ${job.info.kind}** · ${job.status}${lock}\n${owner}${place} · started <t:${Math.floor(job.started / 1000)}:R>${job.stage ? " · " + job.stage : ""}${amount}`;
}

const id = one("staff-jobs");
function control(arg: string, text: string, danger = false) {
    return new ButtonBuilder().setCustomId(id.write(arg)).setLabel(text).setStyle(danger ? ButtonStyle.Danger : ButtonStyle.Secondary);
}

export async function jobsMessage(holder: GuildHolder, member: GuildMember, filter: string, page: number) {
    const rows: Job[] = [];
    for (const job of listJobs(holder, filter === "recent" || filter.startsWith("J"))) {
        if (filter === "mine" && job.info.owner !== member.id || filter.startsWith("J") && job.id !== filter) continue;
        if (await visible(job, member)) rows.push(job);
    }
    const pages = Math.max(1, Math.ceil(rows.length / PAGE));
    page = Math.min(Math.max(1, page), pages);
    const shown = rows.slice((page - 1) * PAGE, page * PAGE);
    const title = filter === "recent" ? "Recent jobs" : filter === "mine" ? "Your active jobs" : filter.startsWith("J") ? "Job status" : "Active jobs";
    const text = shown.map(label).join("\n\n") || "No matching jobs are visible to you.";
    const nav = new ActionRowBuilder<ButtonBuilder>().addComponents(control(`page:${filter}:${page}`, "Refresh"));
    if (page > 1) nav.addComponents(control(`page:${filter}:${page - 1}`, "Previous"));
    if (page < pages) nav.addComponents(control(`page:${filter}:${page + 1}`, "Next"));
    if (filter !== "list") nav.addComponents(control("page:list:1", "Active"));
    if (filter !== "recent") nav.addComponents(control("page:recent:1", "Recent"));
    const components = [nav];
    const stops = shown.filter(job => mayStop(job, member)).map(job => control(`cancel:${job.id}`, `Cancel ${job.id}`, true));
    if (stops.length) components.push(new ActionRowBuilder<ButtonBuilder>().addComponents(stops));
    return { content: `**${title}** · ${rows.length} · page ${page}/${pages}\n\n${text}`, components, allowedMentions: noPings };
}

/** The public response is just an invitation. Even the job names and owners appear only in the private view. */
export async function handleJobRequest(holder: GuildHolder, message: Message<true>, request: JobRequest): Promise<void> {
    const member = await freshStaff(holder, message.author.id);
    if (!member || !enabled(holder)) return;
    let content = "Open your private job list to check progress or stop work.";
    let filter = request.id ?? request.action;
    if (request.action === "stop") {
        const job = request.id === "mine" || request.id === "import"
            ? listJobs(holder).find(row => row.info.owner === member.id && (request.id !== "import" || row.info.kind === "Conversation import"))
            : findJob(holder, request.id!);
        if (filter === "import") filter = "mine";
        if (job && job.info.owner === member.id && await visible(job, member)) {
            content = job.stop();
            filter = job.id;
        } else {
            // Stopping someone else's job needs a private, deliberate press after reviewing the current status.
            content = "Check the job and your cancellation options privately.";
        }
    }
    await Notifier.reply("command-output", message, {
        content, flags: [MessageFlags.SuppressNotifications], allowedMentions: noPings,
        components: [new ActionRowBuilder<ButtonBuilder>().addComponents(control(`open:${filter}:1`, "View jobs"))],
    });
}

export class StaffJobsButton implements Button<string> {
    readonly customId = id;
    readonly queuesTarget = true;
    getID() { return id.id; }
    getBuilder() { return control("open:list:1", "View jobs"); }

    async execute(holder: GuildHolder, interaction: ButtonInteraction, action: string) {
        if (!enabled(holder)) return answerEphemeral(interaction, "Job controls are turned off.");
        const [verb, filter, raw] = action.split(":");
        if (!/^(?:list|mine|recent|J[0-9A-F]{7})$/.test(filter ?? "") || !["open","page","cancel"].includes(verb)) {
            return answerEphemeral(interaction, "Ask for a fresh job list.");
        }
        const privateMessage = interaction.message.flags.has(MessageFlags.Ephemeral);
        if (verb !== "open" && !privateMessage) return answerEphemeral(interaction, "Open your private job list first.");
        if (verb === "open") await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        else await interaction.deferUpdate();
        const member = await freshStaff(holder, interaction.user.id);
        let result: string | undefined;
        if (!member || !enabled(holder)) {
            await interaction.editReply({ content: "Only current staff can manage jobs.", components: [] });
            return;
        }
        if (verb === "cancel") {
            const job = findJob(holder, filter);
            result = job && mayStop(job, member) && await visible(job, member)
                ? job.stop() : "That job has finished or cannot be cancelled by you.";
        }
        const view = await jobsMessage(holder, member, verb === "cancel" ? "list" : filter, Number(raw) || 1);
        await interaction.editReply({ ...view, content: (result ? result + "\n\n" : "") + view.content });
    }
}
