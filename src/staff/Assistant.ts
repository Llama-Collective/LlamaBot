import { reviewCreaPublish } from "../crea/CreaPublishReview.js";
import { createHash, randomUUID } from "node:crypto";
import {
    ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags, type ButtonInteraction, type GuildMember, type Message,
} from "discord.js";
import { one } from "../components/CustomIds.js";
import { isFeatureOn } from "../features/Features.js";
import type { GuildHolder } from "../GuildHolder.js";
import { answerEphemeral } from "../interaction/Reply.js";
import type { Button } from "../interface/Button.js";
import { Notifier } from "../notify/Notifier.js";
import { memberIsStaff } from "../permissions/Permissions.js";
import { RemovalDenied } from "../support/RemovalLimits.js";
import { canRead, freshStaff, noPings } from "./Access.js";
import { RequestError, rule, type Task } from "./Actions.js";
import { JobStopped, withJob } from "./Jobs.js";
import { interpret, looksLikeTool, staffRequest } from "./Requests.js";
import { basis, resolveTarget, targetView, type Target } from "./Target.js";
import { archiveOperation, changeTarget, checkTask, prepareTarget, previewChange, privateText, saveSuggestions } from "./Operations.js";

/** A public message offers only an opaque handle. Its actor and scope come from this guild's short-lived state. */
type Ticket = {
    actor: string; channel: string; original: string; digest: string; prompt: string;
    task: Task; problem?: string; panel?: string; expected?: string; targetId?: string; expires: number;
};
type Checked = { member: GuildMember; message: Message<true>; target?: Target };
const ttl = 10 * 60_000;
const control = one("staff-tool");
const key = (holder: GuildHolder, id: string) => `staff-tool:${holder.getGuildId()}:${id}`;
const digest = (message: Message) => createHash("sha256").update(message.content).update(String(message.editedTimestamp)).digest("hex");
const expired = "This control has expired or belongs to someone else. Mention me for a fresh request.";
const changed = "The submission, its draft or its assignment changed. Review a fresh request before continuing.";

function button(token: string, label: string, style: ButtonStyle = ButtonStyle.Secondary) {
    return new ButtonBuilder().setCustomId(control.write(token)).setLabel(label).setStyle(style);
}

/** Return false for an ordinary chat or submission request. Never let a chat answer execute a tool. */
export async function offerStaffTool(holder: GuildHolder, message: Message<true>, body: string): Promise<boolean> {
    if (!isFeatureOn(holder, "staffAssistant") || !looksLikeTool(body) ||
        message.author.bot || message.webhookId || message.system || message.messageSnapshots?.size ||
        message.guildId !== holder.getGuildId() || message.member && !memberIsStaff(message.member, holder)) return false;
    const actor = message.author.id, channel = message.channelId;
    const original = digest(message);
    const member = await freshStaff(holder, actor);
    if (!member) return false;
    let task: Task | null;
    let problem: string | undefined;
    try {
        task = staffRequest(body, holder.getGuildId()) ?? await withJob(holder, { owner: actor, channel, kind: "Reading a staff request" }, () => interpret(holder, body));
        if (!task) return false;
        checkTask(holder, member, task);
    } catch (error) {
        if (error instanceof JobStopped) return true;
        if (!(error instanceof RequestError)) throw error;
        task = { action: "help" };
        problem = error.message;
    }
    if (!isFeatureOn(holder, "staffAssistant")) return true;
    const id = randomUUID();
    const change = rule(task.action).change;
    const prompt = await Notifier.reply("command-output", message, {
        content: "Open your private staff response.",
        components: [new ActionRowBuilder<ButtonBuilder>().addComponents(button(`open:${id}`, change ? "Review request" : "View response"))],
        allowedMentions: noPings, flags: [MessageFlags.SuppressNotifications],
    });
    const ticket: Ticket = {
        actor, channel, original: message.id, digest: original, task, problem, prompt: prompt.id, expires: Date.now() + ttl,
    };
    holder.getBot().getTempDataStore().addEntry(key(holder, id), ticket, ttl);
    return true;
}

async function check(holder: GuildHolder, interaction: ButtonInteraction, ticket: Ticket): Promise<Checked> {
    if (Date.now() >= ticket.expires || ticket.actor !== interaction.user.id || ticket.channel !== interaction.channelId ||
        interaction.guildId !== holder.getGuildId()) throw new RequestError(expired);
    const member = await freshStaff(holder, ticket.actor);
    if (!member || !await canRead(holder, member, ticket.channel)) throw new RequestError("Your staff or channel access has changed.");
    checkTask(holder, member, ticket.task);
    const message = await interaction.channel?.messages.fetch({ message: ticket.original, cache: false, force: true }).catch(() => null);
    if (!message?.inGuild() || message.guildId !== holder.getGuildId() || message.channelId !== ticket.channel ||
        message.author.id !== member.id || digest(message) !== ticket.digest || message.author.bot || message.webhookId || message.messageSnapshots?.size) {
        throw new RequestError("The original request changed or was removed. Ask again.");
    }
    const action = ticket.task.action;
    const target = rule(action).target ? await resolveTarget(holder, ticket.task, ticket.channel, member) : undefined;
    if (ticket.expected && (!target || ticket.targetId !== target.channel.id || basis(target.submission) !== ticket.expected)) {
        throw new RequestError(changed);
    }
    if (["queue","workload","brief","health","scan","tidy"].includes(action)) {
        const submissions = holder.getSubmissionsChannelId();
        if (!submissions || !await canRead(holder, member, submissions)) throw new RequestError("Check your access to the submissions forum.");
    }
    return { member, message, target };
}

async function review(holder: GuildHolder, interaction: ButtonInteraction, ticket: Ticket, token: string, checked: Checked) {
    const { target, member } = checked;
    if (target) {
        ticket.expected = basis(target.submission);
        ticket.targetId = target.channel.id;
        await prepareTarget(ticket.task, target, member);
        if (ticket.task.user) {
            const user = await holder.getGuild().members.fetch({ user: ticket.task.user, force: true }).catch(() => null);
            if (!user || user.id !== ticket.task.user || user.user.bot) throw new RequestError("Choose a current member as editor.");
        }
    }
    const danger = ["retract","reject","clear"].includes(ticket.task.action);
    const panel = await interaction.editReply({
        content: previewChange(ticket.task, target), allowedMentions: noPings,
        components: [new ActionRowBuilder<ButtonBuilder>().addComponents(
            button("confirm:" + token, danger ? rule(ticket.task.action).label : "Confirm", danger ? ButtonStyle.Danger : ButtonStyle.Primary),
            button("cancel:" + token, "Cancel"),
        )],
    });
    ticket.panel = panel.id;
    holder.getBot().getTempDataStore().addEntry(key(holder, token), ticket, Math.max(0, ticket.expires - Date.now()));
}

async function perform(holder: GuildHolder, interaction: ButtonInteraction, ticket: Ticket, checked: Checked) {
    const { member, target, message } = checked;
    const { task } = ticket;
    const policy = rule(task.action);
    const verify = async () => {
        const live = await check(holder, interaction, ticket);
        if (!target || live.target?.submission !== target.submission) throw new RequestError(changed);
        return live.target;
    };
    const atomic = policy.change && !["suggest", "mineGuides", "retry"].includes(task.action);
    await withJob(holder, {
        kind: policy.label, owner: member.id, channel: target?.channel.id ?? ticket.channel, admin: policy.admin, atomic,
    }, async job => {
        if (ticket.problem) return privateText(interaction, ticket.problem);
        if (!target) return archiveOperation(holder, interaction, task);
        let result: string | null;
        if (task.action === "creaReview") {
            ticket.expected = basis(target.submission);
            ticket.targetId = target.channel.id;
            return reviewCreaPublish(holder, interaction, target.submission, undefined, verify);
        }
        if (!policy.change) {
            result = await targetView(target, task, member);
            job.checkpoint();
            await verify();
        } else if (task.action === "suggest") {
            // The agent takes the target queue itself only when its suggestions are ready.
            result = await saveSuggestions(target, message, verify);
        } else {
            result = await target.submission.run(async () => {
                const fresh = await verify();
                await prepareTarget(task, fresh, member);
                job.checkpoint();
                return changeTarget(fresh, task, interaction, member);
            });
            if (result) result += `\n<#${target.channel.id}>`;
        }
        if (result !== null) await privateText(interaction, result);
    });
}

export class StaffToolButton implements Button<string> {
    readonly customId = control;
    readonly queuesTarget = true;
    getID() { return control.id; }
    getBuilder() { return button("expired", "Staff tools"); }

    async execute(holder: GuildHolder, interaction: ButtonInteraction, input: string): Promise<void> {
        const [action, id, extra] = input.split(":");
        const store = holder.getBot().getTempDataStore();
        const handle = key(holder, id);
        const ticket: Ticket | undefined = store.getEntry(handle)?.data;
        const open = action === "open";
        if (!ticket || extra !== undefined || !["open", "confirm", "cancel"].includes(action) ||
            interaction.guildId !== holder.getGuildId() || interaction.channelId !== ticket.channel || interaction.user.id !== ticket.actor ||
            ticket.expires <= Date.now() || (open ? !!ticket.panel || ticket.prompt !== interaction.message.id :
                !ticket.panel || ticket.panel !== interaction.message.id || !interaction.message.flags.has(MessageFlags.Ephemeral))) {
            return answerEphemeral(interaction, expired);
        }
        // Consume before awaiting Discord. A double click or simultaneous Cancel cannot start another transaction.
        store.removeEntry(handle);
        if (open) await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        else await interaction.deferUpdate();
        try {
            if (action === "cancel") return await privateText(interaction, "Cancelled. No changes were made.");
            const checked = await check(holder, interaction, ticket);
            if (open && rule(ticket.task.action).change) return await review(holder, interaction, ticket, id, checked);
            if (!open) await interaction.editReply({ content: "Working…", components: [], allowedMentions: noPings });
            await perform(holder, interaction, ticket, checked);
        } catch (error) {
            const known = error instanceof RequestError || error instanceof RemovalDenied || error instanceof JobStopped;
            if (!known) console.warn("Staff tool failed", ticket.task.action, error instanceof Error ? error.name : "unknown");
            await privateText(interaction, known ? error.message : "I couldn’t finish this request. Check the target before trying again.");
        }
    }
}
