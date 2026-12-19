import { reviewCreaPublish } from "../crea/CreaPublishReview.js";
import { createHash, randomUUID } from "node:crypto";
import {
    ActionRowBuilder,
    ButtonBuilder,
    ButtonStyle,
    MessageFlags,
    type ButtonInteraction,
    type GuildMember,
    type Message,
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
import { looksLikeTool, staffRequest } from "./Requests.js";
import { askStaff } from "./StaffAgent.js";
import { checkScope, recall, remember, STAFF_TTL as ttl, type Scope, type StaffInput } from "./AgentContext.js";
import type { ToolInteraction } from "../interaction/ToolInput.js";
import { handleImport } from "../conversation/ImportSession.js";
import { card, canIllustrate, silent } from "../ui/Design.js";
import { channelText, publicView, shareable } from "./PublicAnswers.js";
import { jobsMessage, postJobs } from "./JobControls.js";
import { basis, resolveTarget, targetView, type Target } from "./Target.js";
import {
    archiveOperation,
    changeTarget,
    checkTask,
    prepareTarget,
    previewChange,
    privateText,
    saveSuggestions,
} from "./Operations.js";

/** A change preview binds one actor, original request, preview message and draft to a short-lived approval. */
type Ticket = {
    actor: string;
    channel: string;
    original?: string;
    digest?: string;
    scope?: Scope;
    answer?: string;
    jobs?: string;
    task: Task;
    panel?: string;
    expected?: string;
    targetId?: string;
    expires: number;
};
type Checked = { member: GuildMember; message?: Message<true>; target?: Target };
const control = one("staff-tool");
const key = (holder: GuildHolder, id: string) => `staff-tool:${holder.getGuildId()}:${id}`;
const digest = (message: Message) =>
    createHash("sha256").update(message.content).update(String(message.editedTimestamp)).digest("hex");
const expired = "This control has expired or belongs to someone else. Mention me for a fresh request.";
const changed = "The submission, its draft or its assignment changed. Review a fresh request before continuing.";

function button(token: string, label: string, style: ButtonStyle = ButtonStyle.Secondary) {
    return new ButtonBuilder().setCustomId(control.write(token)).setLabel(label).setStyle(style);
}

/** Mentions are answered directly in the channel. Slash commands use the same tools privately. */
async function respond(holder: GuildHolder, input: StaffInput, interaction?: ToolInteraction): Promise<boolean> {
    const { origin, actor, channel } = input;
    const stamp = origin && digest(origin);
    const answer = await askStaff(input);
    if (!answer) return false;
    const { context, reply, presentation } = answer;
    if (origin) {
        const live = await origin.channel.messages.fetch({ message: origin.id, force: true, cache: false }).catch(() => null);
        if (
            !live ||
            live.author.id !== actor ||
            live.channelId !== channel ||
            live.guildId !== holder.getGuildId() ||
            digest(live) !== stamp
        )
            return true;
        if (presentation?.kind === "import") {
            await handleImport(holder, live, input.body, undefined, undefined, presentation.plan);
            return true;
        }
        if (!presentation) {
            const prompt = await channelText(live, reply);
            remember(input, context.memory(reply, prompt));
            return true;
        }
        if (presentation.kind === "jobs") {
            const prompt = await postJobs(holder, live, context.member, presentation.filter, reply);
            remember(input, context.memory(reply, prompt.id));
            return true;
        }
    }
    const task = presentation?.kind === "task" ? presentation.task : { action: "help" as const };
    const id = randomUUID();
    const ticket: Ticket = {
        actor,
        channel,
        original: origin?.id,
        digest: stamp,
        task,
        expires: Date.now() + ttl,
        scope: context.scope,
        ...(presentation?.kind === "task"
            ? { expected: presentation.expected, targetId: presentation.targetId }
            : { answer: reply }),
        jobs: presentation?.kind === "jobs" ? presentation.filter : undefined,
    };
    const checked = await check(holder, interaction, ticket);
    let prompt;
    if (rule(task.action).change) {
        await review(holder, interaction, ticket, id, checked);
        prompt = ticket.panel;
    } else if (interaction) await perform(holder, interaction, ticket, checked);
    else if (origin) prompt = await publicView(holder, origin, checked.member, task, checked.target);
    remember(input, context.memory(reply, prompt));
    return true;
}

export async function staffMention(holder: GuildHolder, message: Message<true>, body: string): Promise<boolean> {
    if (!holder.getBot().models?.client()) return false;
    const actor = message.author.id,
        channel = message.channelId;
    const prior = recall(holder, actor, channel, "mention");
    const continuing = !message.reference?.messageId || message.reference.messageId === prior?.prompt;
    try {
        if ("sendTyping" in message.channel) void message.channel.sendTyping().catch(() => {});
        return await respond(holder, { holder, actor, channel, body, origin: message, prior: continuing ? prior : undefined });
    } catch (error) {
        if (error instanceof JobStopped) return true;
        if (!(error instanceof RequestError))
            console.warn("Staff assistant failed", error instanceof Error ? error.name : "unknown");
        await Notifier.reply("command-output", message, {
            content:
                error instanceof RequestError
                    ? error.message
                    : "I couldn’t finish that request. Check the source and your access, or try /llama ask privately.",
            allowedMentions: silent,
            flags: [MessageFlags.SuppressNotifications],
        }).catch(() => {});
        return true;
    }
}

export async function privateQuestion(holder: GuildHolder, interaction: ToolInteraction, body: string) {
    const actor = interaction.user.id,
        channel = interaction.channelId;
    try {
        const prior = recall(holder, actor, channel, "private");
        if (await respond(holder, { holder, actor, channel, body, prior, cutoff: interaction.id }, interaction)) return;
        const task = staffRequest(body, holder.getGuildId());
        if (!task)
            return privateText(
                interaction,
                "I couldn’t reach the assistant. The review commands and /llama jobs are still available."
            );
        const ticket: Ticket = { actor, channel, task, expires: Date.now() + ttl };
        const checked = await check(holder, interaction, ticket);
        if (rule(task.action).change) await review(holder, interaction, ticket, randomUUID(), checked);
        else await perform(holder, interaction, ticket, checked);
    } catch (error) {
        if (!(error instanceof RequestError || error instanceof JobStopped))
            console.warn("Private staff assistant failed", error instanceof Error ? error.name : "unknown");
        await privateText(
            interaction,
            error instanceof RequestError || error instanceof JobStopped
                ? error.message
                : "I couldn’t complete that request. No further action will run."
        );
    }
}

/** Return false for an ordinary chat or submission request. Never let a chat answer execute a tool. */
export async function offerStaffTool(holder: GuildHolder, message: Message<true>, body: string): Promise<boolean> {
    if (
        !isFeatureOn(holder, "staffAssistant") ||
        !looksLikeTool(body) ||
        message.author.bot ||
        message.webhookId ||
        message.system ||
        message.messageSnapshots?.size ||
        message.guildId !== holder.getGuildId() ||
        (message.member && !memberIsStaff(message.member, holder))
    )
        return false;
    const actor = message.author.id,
        channel = message.channelId;
    const original = digest(message);
    const member = await freshStaff(holder, actor);
    if (!member) return false;
    try {
        const task = staffRequest(body, holder.getGuildId());
        if (!task) return false;
        const ticket: Ticket = { actor, channel, original: message.id, digest: original, task, expires: Date.now() + ttl };
        const checked = await check(holder, undefined, ticket);
        if (rule(task.action).change) await review(holder, undefined, ticket, randomUUID(), checked);
        else await publicView(holder, message, checked.member, task, checked.target);
    } catch (error) {
        if (error instanceof JobStopped) return true;
        if (!(error instanceof RequestError))
            console.warn("Staff fallback unavailable", error instanceof Error ? error.name : "unknown");
        await channelText(message, error instanceof RequestError ? error.message : "I couldn’t get an answer for that request.");
    }
    return true;
}

async function check(holder: GuildHolder, interaction: ToolInteraction | undefined, ticket: Ticket): Promise<Checked> {
    if (
        Date.now() >= ticket.expires ||
        (interaction &&
            (ticket.actor !== interaction.user.id ||
                ticket.channel !== interaction.channelId ||
                interaction.guildId !== holder.getGuildId()))
    )
        throw new RequestError(expired);
    const member = await checkScope(holder, ticket.actor, ticket.channel, ticket.scope);
    checkTask(holder, member, ticket.task);
    let message: Message<true> | undefined;
    if (ticket.original) {
        const room =
            interaction?.channel ??
            (await holder
                .getGuild()
                .channels.fetch(ticket.channel)
                .catch(() => null));
        const live =
            room && "messages" in room
                ? await room.messages.fetch({ message: ticket.original, cache: false, force: true }).catch(() => null)
                : null;
        if (
            !live?.inGuild() ||
            live.guildId !== holder.getGuildId() ||
            live.channelId !== ticket.channel ||
            live.author.id !== member.id ||
            digest(live) !== ticket.digest ||
            live.author.bot ||
            live.webhookId ||
            live.messageSnapshots?.size
        ) {
            throw new RequestError("The original request changed or was removed. Ask again.");
        }
        message = live;
    }
    const action = ticket.task.action;
    const target = rule(action).target ? await resolveTarget(holder, ticket.task, ticket.channel, member) : undefined;
    if (target && ticket.original) await shareable(holder, member, ticket.channel, target.channel.id);
    if (ticket.expected && (!target || ticket.targetId !== target.channel.id || basis(target.submission) !== ticket.expected)) {
        throw new RequestError(changed);
    }
    if (["queue", "workload", "brief", "health", "scan", "tidy"].includes(action)) {
        const submissions = holder.getSubmissionsChannelId();
        if (!submissions || !(await canRead(holder, member, submissions)))
            throw new RequestError("Check your access to the submissions forum.");
    }
    return { member, message, target };
}

/** The bounded note is part of the change the staff member sees. Keep its controls on this same message. */
export function changePreview(task: Task, target: Target | undefined, token: string, actor: string, expires: number) {
    const danger = ["retract", "reject", "clear"].includes(task.action);
    const title = rule(task.action).label;
    const body = previewChange(task, target);
    const description = [body, `<@${actor}> can confirm until <t:${Math.floor(expires / 1000)}:t>.`].filter(Boolean).join("\n\n");
    if (description.length > 4096)
        throw new RequestError("The change is too long to preview in full. Please shorten your request.");
    const embed = card(title, danger ? "warning" : "waiting", description);
    return {
        embeds: [embed],
        allowedMentions: noPings,
        components: [
            new ActionRowBuilder<ButtonBuilder>().addComponents(
                button("confirm:" + token, danger ? title : "Confirm", danger ? ButtonStyle.Danger : ButtonStyle.Primary),
                button("cancel:" + token, "Cancel")
            ),
        ],
    };
}

async function review(
    holder: GuildHolder,
    interaction: ToolInteraction | undefined,
    ticket: Ticket,
    token: string,
    checked: Checked
) {
    const { target, member } = checked;
    if (target) {
        ticket.expected = basis(target.submission);
        ticket.targetId = target.channel.id;
        await prepareTarget(ticket.task, target, member);
        if (ticket.task.user) {
            const user = await holder
                .getGuild()
                .members.fetch({ user: ticket.task.user, force: true })
                .catch(() => null);
            if (!user || user.id !== ticket.task.user || user.user.bot)
                throw new RequestError("Choose a current member as editor.");
        }
    }
    const options = changePreview(ticket.task, target, token, ticket.actor, ticket.expires);
    if (!checked.message && !interaction) throw new RequestError(expired);
    const panel = checked.message
        ? await Notifier.reply("command-output", checked.message, {
              ...options,
              flags: [MessageFlags.SuppressNotifications],
          })
        : await interaction!.editReply(options);
    ticket.panel = panel.id;
    holder
        .getBot()
        .getTempDataStore()
        .addEntry(key(holder, token), ticket, Math.max(0, ticket.expires - Date.now()));
}

async function perform(holder: GuildHolder, interaction: ToolInteraction, ticket: Ticket, checked: Checked) {
    const { member, target, message } = checked;
    const { task } = ticket;
    if (ticket.jobs) {
        await interaction.editReply(
            await jobsMessage(holder, member, ticket.jobs, 1, ticket.answer, canIllustrate(interaction.appPermissions))
        );
        return;
    }
    if (ticket.answer) return privateText(interaction, ticket.answer);
    const policy = rule(task.action);
    const verify = async () => {
        const live = await check(holder, interaction, ticket);
        if (!target || live.target?.submission !== target.submission) throw new RequestError(changed);
        return live.target;
    };
    const atomic = policy.change && !["suggest", "mineGuides", "retry"].includes(task.action);
    await withJob(
        holder,
        {
            kind: policy.label,
            owner: member.id,
            channel: target?.channel.id ?? ticket.channel,
            admin: policy.admin,
            atomic,
        },
        async (job) => {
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
                result = await saveSuggestions(target, message, verify, member.id, task.text ?? "");
            } else {
                if (!interaction.isButton()) throw new RequestError("Review the requested change first.");
                result = await target.submission.run(async () => {
                    const fresh = await verify();
                    await prepareTarget(task, fresh, member);
                    job.checkpoint();
                    return changeTarget(fresh, task, interaction, member);
                });
                if (result) result += `\n<#${target.channel.id}>`;
            }
            if (result !== null) await privateText(interaction, result);
        }
    );
}

export class StaffToolButton implements Button<string> {
    readonly customId = control;
    readonly queuesTarget = true;
    getID() {
        return control.id;
    }
    getBuilder() {
        return button("expired", "Staff tools");
    }

    async execute(holder: GuildHolder, interaction: ButtonInteraction, input: string): Promise<void> {
        const [action, id, extra] = input.split(":");
        const store = holder.getBot().getTempDataStore();
        const handle = key(holder, id);
        const ticket: Ticket | undefined = store.getEntry(handle)?.data;
        if (
            !ticket ||
            extra !== undefined ||
            !["confirm", "cancel"].includes(action) ||
            interaction.guildId !== holder.getGuildId() ||
            interaction.channelId !== ticket.channel ||
            interaction.user.id !== ticket.actor ||
            ticket.expires <= Date.now() ||
            !ticket.panel ||
            ticket.panel !== interaction.message.id ||
            interaction.message.flags.has(MessageFlags.Ephemeral) === !!ticket.original
        )
            return answerEphemeral(interaction, expired);
        // Consume before awaiting Discord. A double click or simultaneous Cancel cannot start another transaction.
        store.removeEntry(handle);
        const shared = !!ticket.original;
        if (shared && action !== "cancel") await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        else await interaction.deferUpdate();
        try {
            if (action === "cancel") return await privateText(interaction, "Cancelled. No changes were made.");
            const checked = await check(holder, interaction, ticket);
            if (!shared)
                await interaction.editReply({ content: "Working…", embeds: [], components: [], allowedMentions: noPings });
            await perform(holder, interaction, ticket, checked);
            if (shared)
                await interaction.message
                    .edit({
                        content: `${rule(ticket.task.action).label} · Confirmed by <@${ticket.actor}>`,
                        components: [],
                        embeds: [],
                        allowedMentions: noPings,
                    })
                    .catch(() => {});
        } catch (error) {
            const known = error instanceof RequestError || error instanceof RemovalDenied || error instanceof JobStopped;
            if (!known) console.warn("Staff tool failed", ticket.task.action, error instanceof Error ? error.name : "unknown");
            if (shared)
                await interaction.message
                    .edit({ content: "This preview has closed.", embeds: [], components: [], allowedMentions: noPings })
                    .catch(() => {});
            await privateText(
                interaction,
                known ? error.message : "I couldn’t finish this request. Check the target before trying again."
            );
        }
    }
}
