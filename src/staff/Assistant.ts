import { editMessage } from "../ui/Outbound.js";
import { applyEditPlan } from "./ApplyEditPlan.js";
import { canEditVersion, prepareEdit, type Review } from "./EditPlan.js";
import { amendForm, amendmentControl, amendValues, editPreview, reviewEdit } from "./EditReview.js";
import { updateEvidence } from "./DraftUpdate.js";
import { reviewCreaPublish } from "../crea/CreaPublishReview.js";
import { reviewPublication } from "../announce/PublicationReview.js";
import { hasTesting } from "../announce/PublishSession.js";
import { isFeatureOn } from "../features/Features.js";
import { refreshFindingDecision } from "../crea/CreaRecord.js";
import { applyResult, resultCard, resultReceipt, resultReview, type ResultReview } from "./ResultReview.js";
import { createHash, randomUUID } from "node:crypto";
import {
    ActionRowBuilder,
    ButtonBuilder,
    ButtonStyle,
    MessageFlags,
    type ButtonInteraction,
    type GuildMember,
    type Message,
    type ModalSubmitInteraction,
} from "discord.js";
import { one } from "../components/CustomIds.js";
import type { GuildHolder } from "../GuildHolder.js";
import { answerEphemeral } from "../interaction/Reply.js";
import type { Button } from "../interface/Button.js";
import type { Modal } from "../interface/Modal.js";
import { Notifier } from "../notify/Notifier.js";
import { memberIsStaff } from "../permissions/Permissions.js";
import { applyPreference, preparePreference, preferenceMember, type PreferencePlan } from "../preferences/Preferences.js";
import { asPersonalTask } from "../preferences/SettingsTools.js";
import { RemovalDenied, retireOutput } from "../support/RemovalLimits.js";
import { canRead, noPings } from "./Access.js";
import { isFindingAction, isSessionAction, RequestError, rule, type Task } from "./Actions.js";
import { JobStopped, withJob } from "./Jobs.js";
import { staffRequest } from "./Requests.js";
import { askStaff } from "./StaffAgent.js";
import { checkScope, recall, remember, STAFF_TTL as ttl, type Scope, type StaffInput } from "./AgentContext.js";
import type { ToolInteraction } from "../interaction/ToolInput.js";
import { handleImport } from "../conversation/ImportSession.js";
import { card, canIllustrate, silent } from "../ui/Design.js";
import { channelText, publicView, shareable } from "./PublicAnswers.js";
import { jobsMessage, postJobs } from "./JobControls.js";
import { basis, resolveTarget, staffListId, targetPage, type StaffList, type Target } from "./Target.js";
import {
    archiveOperation,
    changeTarget,
    checkTask,
    prepareTarget,
    previewChange,
    privateText,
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
    personalOnly?: boolean;
    plan?: PreferencePlan;
    edit?: Review;
    result?: ResultReview;
    panel?: string;
    expected?: string;
    expectedEdit?: string | null;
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

/** Only these fixed, non-sensitive reasons may be shown to the rest of the channel. */
class PreviewNotice extends RequestError {
    constructor(readonly notice: string, hint: string) {
        super(`${notice} ${hint}`);
    }
}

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
    if (input.personalOnly && presentation && (presentation.kind !== "task" || presentation.task.action !== "personal"))
        throw new RequestError("This request can only change your own preferences.");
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
            remember(input, context.memory(reply, prompt, answer.clarification));
            return true;
        }
        if (presentation.kind === "jobs") {
            const prompt = await postJobs(holder, live, context.member, presentation.filter, reply);
            remember(input, context.memory(reply, prompt.id));
            return true;
        }
    }
    if (interaction && input.personalOnly && !presentation) {
        await privateText(interaction, reply);
        remember(input, context.memory(reply));
        return true;
    }
    const task = presentation?.kind === "task" ? presentation.task : { action: "help" as const };
    const id = randomUUID();
    const ticket: Ticket = {
        actor,
        channel,
        original: origin?.id,
        digest: stamp,
        task,
        personalOnly: input.personalOnly,
        expires: Date.now() + ttl,
        scope: context.scope,
        ...(presentation?.kind === "task"
            ? { expected: presentation.expected, targetId: presentation.targetId }
            : { answer: reply }),
        jobs: presentation?.kind === "jobs" ? presentation.filter : undefined,
    };
    const checked = await check(holder, interaction, ticket);
    let prompt;
    if (rule(task.action).change || (origin && isSessionAction(task.action))) {
        await review(holder, interaction, ticket, id, checked);
        prompt = ticket.panel;
    } else if (interaction) await perform(holder, interaction, ticket, checked);
    else if (origin) prompt = await publicView(holder, origin, checked.member, task, checked.target);
    remember(input, context.memory(reply, prompt, answer.clarification));
    return true;
}

export async function staffMention(
    holder: GuildHolder,
    message: Message<true>,
    body: string,
    personalOnly = false
): Promise<boolean> {
    const actor = message.author.id,
        channel = message.channelId;
    const prior = recall(holder, actor, channel, personalOnly ? "my-mention" : "mention");
    const continuing = !message.reference?.messageId || message.reference.messageId === prior?.prompt;
    try {
        if ("sendTyping" in message.channel) void message.channel.sendTyping().catch(() => {});
        const handled = await respond(holder, {
            holder,
            actor,
            channel,
            body,
            personalOnly,
            origin: message,
            prior: continuing ? prior : undefined,
        });
        if (!handled) throw new RequestError("I couldn’t reach the assistant. Nothing was changed. Try again or use a slash command.");
        return true;
    } catch (error) {
        if (error instanceof JobStopped) return true;
        if (!(error instanceof RequestError))
            console.warn("Staff assistant failed", error instanceof Error ? error.name : "unknown");
        await Notifier.reply("command-output", message, {
            content:
                error instanceof RequestError
                    ? error.message
                    : personalOnly
                      ? "I couldn’t finish that request. Use /llama settings to check your preferences."
                      : "I couldn’t finish that request. Check the source and your access, or try /llama ask privately.",
            allowedMentions: silent,
            flags: [MessageFlags.SuppressNotifications],
        }).catch(() => {});
        return true;
    }
}

export async function privateQuestion(holder: GuildHolder, interaction: ToolInteraction, body: string, personalOnly = false) {
    const actor = interaction.user.id,
        channel = interaction.channelId;
    try {
        const prior = recall(holder, actor, channel, personalOnly ? "my-private" : "private");
        const parent = interaction.channel?.isThread() ? interaction.channel.parentId : null;
        if (
            await respond(
                holder,
                { holder, actor, channel, body, prior, personalOnly, parent, cutoff: interaction.id },
                interaction
            )
        )
            return;
        const parsed = staffRequest(body, holder.getGuildId());
        const task = parsed && asPersonalTask(parsed);
        if (personalOnly && task?.action !== "personal")
            return privateText(
                interaction,
                "I couldn’t reach the assistant. Run /llama settings without a request to see your preferences."
            );
        if (!task)
            return privateText(
                interaction,
                "I couldn’t reach the assistant. The review commands and /llama jobs are still available."
            );
        const ticket: Ticket = { actor, channel, task, personalOnly, expires: Date.now() + ttl };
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

async function check(holder: GuildHolder, interaction: ToolInteraction | ModalSubmitInteraction | undefined, ticket: Ticket): Promise<Checked> {
    if (
        Date.now() >= ticket.expires ||
        (interaction &&
            (ticket.actor !== interaction.user.id ||
                ticket.channel !== interaction.channelId ||
                interaction.guildId !== holder.getGuildId()))
    )
        throw new RequestError(expired);
    if (ticket.personalOnly && ticket.task.action !== "personal") throw new RequestError(expired);
    const member = ticket.personalOnly
        ? await preferenceMember(holder, ticket.actor, ticket.channel)
        : await checkScope(holder, ticket.actor, ticket.channel, ticket.scope);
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
            throw new PreviewNotice("The original request changed or was removed. Nothing was applied.", "Ask again for a new preview.");
        }
        message = live;
    }
    const action = ticket.task.action;
    const target = rule(action).target ? await resolveTarget(holder, ticket.task, ticket.channel, member) : undefined;
    if (target && ticket.edit?.changesVersion && !canEditVersion(target, member))
        throw new RequestError("You no longer have permission to edit the draft’s Minecraft version.");
    if (target && ticket.original) await shareable(holder, member, ticket.channel, target.channel.id);
    if (ticket.expected && (!target || ticket.targetId !== target.channel.id || basis(target.submission) !== ticket.expected)) {
        if (ticket.task.wording && target && ticket.targetId === target.channel.id &&
            ticket.expectedEdit !== (target.submission.getRevisionsManager().getCurrentRevision()?.id ?? null)) {
            throw new PreviewNotice("The draft changed after this suggestion. Nothing was applied.", "Ask for a new suggestion on the latest text.");
        }
        throw new PreviewNotice("The submission changed after this preview. Nothing was applied.", "Review a fresh preview before continuing.");
    }
    if (["queue", "workload", "brief", "health", "scan", "tidy"].includes(action)) {
        const submissions = holder.getSubmissionsChannelId();
        if (!submissions || !(await canRead(holder, member, submissions)))
            throw new RequestError("Check your access to the submissions forum.");
    }
    return { member, message, target };
}

/** The bounded note is part of the change the staff member sees. Keep its controls on this same message. */
export function changePreview(
    task: Task,
    target: Target | undefined,
    token: string,
    actor: string,
    expires: number,
    plan?: PreferencePlan,
    result?: ResultReview,
    showEvidence = false
) {
    if (target && result) {
        const controls = new ActionRowBuilder<ButtonBuilder>();
        if (result.total > 1) controls.addComponents(
            button("prev:" + token, "Previous").setDisabled(!result.offset),
            button("next:" + token, "Next").setDisabled(result.offset + 1 >= result.total));
        controls.addComponents(button("confirm:" + token, result.exclude ? "Exclude this result" : "Restore this result",
            ButtonStyle.Primary), button("cancel:" + token, "Cancel"));
        return {embeds: [resultCard(result, target, actor, expires, showEvidence)], allowedMentions: noPings, components: [controls]};
    }
    if (target && isSessionAction(task.action)) {
        const text = task.action === "creaReview" ? "Choose which timelines to leave out of the published copy. The live session keeps every timeline."
            : task.action === "foldTimelines" ? "Choose timelines to fold out of the shared session. The original data stays recoverable."
            : "Choose which folded timelines to return to the shared session.";
        const description = `<#${target.channel.id}> · ${text}\n\n<@${actor}> can review privately until <t:${Math.floor(expires / 1000)}:t>.`;
        return {embeds: [card(rule(task.action).label, "waiting", description)], allowedMentions: noPings,
            components: [new ActionRowBuilder<ButtonBuilder>().addComponents(button("confirm:" + token, "Choose timelines", ButtonStyle.Primary),
                button("cancel:" + token, "Cancel"))]};
    }
    const danger = ["retract", "reject", "clear"].includes(task.action);
    if (task.action === "suggest") throw new RequestError("Wait for the edit preview.");
    const title = plan?.title ?? rule(task.action).label;
    const body = plan?.description ?? previewChange(task, target);
    const description = [body, `<@${actor}> can confirm until <t:${Math.floor(expires / 1000)}:t>.`].filter(Boolean).join("\n\n");
    if (description.length > 4096)
        throw new RequestError("The change is too long to preview in full. Please shorten your request.");
    const embed = card(title, danger ? "warning" : "waiting", description);
    return {
        embeds: [embed],
        allowedMentions: noPings,
        components: [
            new ActionRowBuilder<ButtonBuilder>().addComponents(
                button(
                    "confirm:" + token,
                    danger ? title : "Confirm",
                    danger ? ButtonStyle.Danger : ButtonStyle.Primary
                ),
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
        if (ticket.task.wording) ticket.expectedEdit = target.submission.getRevisionsManager().getCurrentRevision()?.id ?? null;
        ticket.targetId = target.channel.id;
        await prepareTarget(ticket.task, target, member);
        if (ticket.task.action === "publish" && (isFeatureOn(holder, "aiAnnouncements") || hasTesting(target.submission))) {
            const source = checked.message ?? interaction;
            if (!source) throw new RequestError(expired);
            return reviewPublication(target.submission, source, member, {
                silent: ticket.task.silent || undefined, details: {message: ticket.task.text},
                authorize: async component => {
                    const current = await check(holder, component, ticket);
                    if (!current.target) throw new RequestError(changed);
                    await prepareTarget(ticket.task, current.target, current.member);
                    return current.member;
                },
            });
        }
        if (ticket.task.user) {
            const user = await holder
                .getGuild()
                .members.fetch({ user: ticket.task.user, force: true })
                .catch(() => null);
            if (!user || user.id !== ticket.task.user || user.user.bot)
                throw new RequestError("Choose a current member as editor.");
        }
    }
    if (ticket.task.action === "personal") {
        if (!ticket.task.preference) throw new RequestError("Choose a setting first.");
        ticket.plan = await preparePreference(
            holder,
            member,
            ticket.task.preference,
            ticket.original ? ticket.channel : undefined
        );
    }
    if (target && isFindingAction(ticket.task.action)) {
        ticket.result = await resultReview(target, member, ticket.task, 0, undefined, checked.message?.reference?.messageId);
        await check(holder, interaction, ticket);
    }
    if (target && ticket.task.action === "suggest") {
        if (interaction) await privateText(interaction, "Preparing the preview…");
        else if (checked.message && "sendTyping" in checked.message.channel)
            void checked.message.channel.sendTyping().catch(() => {});
        ticket.edit = await buildReview(holder, interaction, ticket, target, member);
    }
    const options = ticket.edit ? editPreview(ticket.edit, token, ticket.actor, ticket.expires)
        : changePreview(ticket.task, target, token, ticket.actor, ticket.expires, ticket.plan, ticket.result,
            !ticket.original || ticket.channel === target?.channel.id);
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

async function buildReview(holder: GuildHolder, interaction: ToolInteraction | ModalSubmitInteraction | undefined,
    ticket: Ticket, target: Target, member: GuildMember, amendment?: ReturnType<typeof amendValues>) {
    return withJob(holder, { kind: "Preparing edits", owner: member.id, channel: target.channel.id }, async job => {
        const proposed = await prepareEdit(target, member, ticket.task, amendment);
        job.checkpoint();
        const live = await check(holder, interaction, ticket);
        if (!live.target || live.target.submission !== target.submission) throw new RequestError(changed);
        await prepareTarget(ticket.task, live.target, live.member);
        await updateEvidence(live.target, ticket.task.draftUpdate?.source);
        job.checkpoint();
        const review = reviewEdit(live.target, ticket.task, proposed);
        if (review.changesVersion && !canEditVersion(live.target, live.member))
            throw new RequestError("Only authors and editors can change the draft’s Minecraft version.");
        return review;
    });
}

async function perform(holder: GuildHolder, interaction: ToolInteraction, ticket: Ticket, checked: Checked) {
    const { member, target } = checked;
    const { task } = ticket;
    if (task.action === "personal") {
        if (!interaction.isButton() || !ticket.plan || interaction.user.id !== member.id) throw new RequestError(expired);
        const result = await applyPreference(holder, member.id, ticket.channel, ticket.plan, !!ticket.original);
        return privateText(interaction, result);
    }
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
    const atomic = policy.change && !["mineGuides", "retry"].includes(task.action);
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
            if (isSessionAction(task.action)) {
                await prepareTarget(task, target, member);
                ticket.expected = basis(target.submission);
                ticket.targetId = target.channel.id;
                return reviewCreaPublish(holder, interaction, target.submission, undefined, verify,
                    {mode: task.action === "foldTimelines" ? "fold" : task.action === "unfoldTimelines" ? "unfold" : "publish", timeline: task.timeline});
            }
            if (isFindingAction(task.action)) {
                const decision = ticket.result;
                if (!interaction.isButton() || !decision || decision.exclude !== (task.action === "excludeFinding"))
                    throw new RequestError(expired);
                await privateText(interaction, decision.exclude ? "Moving the result to history…" : "Restoring the result…");
                const receipt = await target.submission.run(async () => {
                    const live = await check(holder, interaction, ticket);
                    if (!live.target || live.target.submission !== target.submission) throw new RequestError(changed);
                    await prepareTarget(task, live.target, live.member);
                    return applyResult(live.target, live.member, decision);
                });
                // Refresh outside the submission queue. The long poll may already be applying the same change.
                const refreshed = await refreshFindingDecision(target.submission, decision.receipt).then(() => true, () => false);
                return privateText(interaction, receipt + (refreshed ? "" : "\nCrea saved the decision. The checklist update is pending."))
                    .catch(() => console.warn("Could not deliver the Crea decision receipt."));
            }
            if (!policy.change) {
                const view = await targetPage(target, task, member);
                job.checkpoint();
                await verify();
                return privateText(interaction, view.text, view.controls);
            } else {
                if (!interaction.isButton()) throw new RequestError("Review the requested change first.");
                result = await target.submission.run(async () => {
                    const fresh = await verify();
                    await prepareTarget(task, fresh, member);
                    job.checkpoint();
                    if (task.action === "suggest") {
                        if (!ticket.edit || ticket.edit.page !== ticket.edit.pages.length - 1) throw new RequestError(expired);
                        return applyEditPlan(fresh, member, task, ticket.edit.plan, verify);
                    }
                    return changeTarget(fresh, task, interaction, member);
                });
                if (result && !ticket.edit) result += `\n<#${target.channel.id}>`;
            }
            if (result !== null && ticket.edit) {
                await privateText(interaction, result).catch(() => console.warn("Could not deliver the saved submission receipt."));
            } else if (result !== null) await privateText(interaction, result);
        }
    );
}

/** A shared list opens a private copy. Each click resolves the submission and the viewer's current access. */
export class StaffListButton implements Button<StaffList> {
    readonly customId = staffListId;
    readonly queuesTarget = true;
    getID() { return this.customId.id; }
    getBuilder(input: StaffList, label: string) {
        return new ButtonBuilder().setCustomId(this.customId.write(input)).setLabel(label).setStyle(ButtonStyle.Secondary);
    }
    async execute(holder: GuildHolder, interaction: ButtonInteraction, task: StaffList) {
        if (interaction.message.flags.has(MessageFlags.Ephemeral)) await interaction.deferUpdate();
        else await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        try {
            const { user, channelId } = interaction;
            if (interaction.guildId !== holder.getGuildId()) throw new RequestError(expired);
            const member = await checkScope(holder, user.id, channelId);
            checkTask(holder, member, task);
            const target = await resolveTarget(holder, task, channelId, member);
            const view = await targetPage(target, task, member);
            await privateText(interaction, view.text, view.controls);
        } catch (error) {
            if (!(error instanceof RequestError)) throw error;
            await privateText(interaction, error.message);
        }
    }
}

/** Give each displayed revision a new handle. An old modal or double click must not
 * be able to apply an edit that the requester has not seen. */
async function replaceReview(holder: GuildHolder, interaction: ButtonInteraction | ModalSubmitInteraction,
    ticket: Ticket, edit: Review) {
    const token = randomUUID();
    const payload = editPreview(edit, token, ticket.actor, ticket.expires);
    await interaction.editReply(payload);
    holder.getBot().getTempDataStore().addEntry(key(holder, token), { ...ticket, edit }, Math.max(0, ticket.expires - Date.now()));
}

export class StaffAmendModal implements Modal<string> {
    readonly customId = amendmentControl;
    readonly queuesTarget = true;
    getID() { return amendmentControl.id; }
    getBuilder(edit: Review, id: string, shared: boolean) { return amendForm(edit, id, shared); }

    async execute(holder: GuildHolder, interaction: ModalSubmitInteraction, id: string) {
        const store = holder.getBot().getTempDataStore();
        const handle = key(holder, id);
        const ticket: Ticket | undefined = store.getEntry(handle)?.data;
        if (!ticket?.edit || ticket.task.action !== "suggest" || !interaction.isFromMessage() ||
            interaction.guildId !== holder.getGuildId() || interaction.channelId !== ticket.channel ||
            interaction.user.id !== ticket.actor || ticket.panel !== interaction.message.id ||
            interaction.message.flags.has(MessageFlags.Ephemeral) === !!ticket.original || ticket.expires <= Date.now())
            return answerEphemeral(interaction, expired);
        store.removeEntry(handle);
        await interaction.deferUpdate();
        let reusable = false;
        try {
            const { target, member } = await check(holder, interaction, ticket);
            if (!target) throw new RequestError(expired);
            await updateEvidence(target, ticket.task.draftUpdate?.source);
            reusable = true;
            const amendment = amendValues(ticket.edit, interaction.fields);
            if (!amendment.request && !Object.keys(amendment.plan).length) {
                await interaction.editReply({ content: "All changes removed. The submission is unchanged.",
                    components: [], embeds: [], allowedMentions: noPings });
                return;
            }
            await interaction.editReply({ content: "Updating the preview…", embeds: [], components: [], allowedMentions: noPings });
            const updated = await buildReview(holder, interaction, ticket, target, member, amendment);
            await replaceReview(holder, interaction, ticket, updated);
        } catch (error) {
            const notice = error instanceof RequestError ? error.message : "I couldn’t revise this preview. Nothing was applied.";
            if (reusable) {
                try {
                    const previous = await check(holder, interaction, ticket);
                    if (!previous.target) throw new RequestError(expired);
                    await updateEvidence(previous.target, ticket.task.draftUpdate?.source);
                    await replaceReview(holder, interaction, ticket, ticket.edit);
                    return answerEphemeral(interaction, notice + " The previous preview is still available.");
                } catch { /* Retire the preview if access or the submission changed. */ }
            }
            await interaction.editReply({ content: "This preview is no longer available. Nothing was applied.",
                embeds: [], components: [], allowedMentions: noPings });
            await answerEphemeral(interaction, notice);
        }
    }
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
            !(["confirm", "cancel"].includes(action) || (ticket.edit && ["amend", "prev", "next"].includes(action)) ||
                (ticket.result && ["prev", "next"].includes(action))) ||
            interaction.guildId !== holder.getGuildId() ||
            interaction.channelId !== ticket.channel ||
            interaction.user.id !== ticket.actor ||
            ticket.expires <= Date.now() ||
            !ticket.panel ||
            ticket.panel !== interaction.message.id ||
            interaction.message.flags.has(MessageFlags.Ephemeral) === !!ticket.original
        )
            return answerEphemeral(interaction, expired);
        if (ticket.edit && action === "amend") {
            try {
                // A modal must be the initial Discord response. For a local edit the requester
                // already sees these choices here. Recheck all sources on submit and on Apply.
                if (ticket.targetId !== ticket.channel) await check(holder, interaction, ticket);
                else if (!interaction.inCachedGuild() || !memberIsStaff(interaction.member, holder)) throw new RequestError(expired);
                if (store.getEntry(handle)?.data !== ticket) throw new RequestError(expired);
                await interaction.showModal(amendForm(ticket.edit, id, !!ticket.original));
            } catch (error) {
                await answerEphemeral(interaction, error instanceof RequestError ? error.message : "I couldn’t open the form. Try again.");
            }
            return;
        }
        if (ticket.edit && action === "confirm" && ticket.edit.page !== ticket.edit.pages.length - 1)
            return answerEphemeral(interaction, "Review the remaining pages before applying.");
        // Consume before awaiting Discord. A double click or simultaneous Cancel cannot start another transaction.
        store.removeEntry(handle);
        if (ticket.result && (action === "prev" || action === "next")) {
            await interaction.deferUpdate();
            try {
                const {target, member} = await check(holder, interaction, ticket);
                if (!target) throw new RequestError(expired);
                const offset = ticket.result.offset + (action === "prev" ? -1 : 1);
                const result = await resultReview(target, member, ticket.task, offset, ticket.result.version);
                await check(holder, interaction, ticket);
                const token = randomUUID();
                await interaction.editReply(changePreview(ticket.task, target, token, ticket.actor, ticket.expires, undefined, result,
                    !ticket.original || ticket.channel === target.channel.id));
                store.addEntry(key(holder, token), {...ticket, result}, Math.max(0, ticket.expires - Date.now()));
            } catch {
                await interaction.editReply({content: "This result review is out of date. Ask for a new one.", embeds: [], components: []});
            }
            return;
        }
        if (ticket.edit && (action === "prev" || action === "next")) {
            await interaction.deferUpdate();
            try {
                await check(holder, interaction, ticket);
                const page = ticket.edit.page + (action === "prev" ? -1 : 1);
                if (!ticket.edit.pages[page]) throw new RequestError(expired);
                await replaceReview(holder, interaction, ticket, { ...ticket.edit, page });
            } catch {
                await interaction.editReply({ content: "This preview is out of date. Ask for a new one.", embeds: [], components: [] });
            }
            return;
        }
        const shared = !!ticket.original;
        if (shared && (action !== "cancel" || ticket.edit))
            await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        else await interaction.deferUpdate();
        try {
            if (action === "cancel") {
                if (shared && ticket.edit)
                    await retireOutput(holder, interaction.message, "Changes declined.").catch(() => {});
                return await privateText(
                    interaction,
                    ticket.edit ? "Changes declined. The submission is unchanged." : "Cancelled. No changes were made."
                );
            }
            const checked = await check(holder, interaction, ticket);
            if (ticket.edit)
                await privateText(interaction, ticket.edit.plan.images || ticket.edit.plan.attachments
                    ? "Checking the uploads and saving changes…" : "Saving changes…");
            else if (!shared)
                await interaction.editReply({ content: "Working…", embeds: [], components: [], allowedMentions: noPings });
            await perform(holder, interaction, ticket, checked);
            if (shared && (ticket.edit || ticket.task.action === "hold" || ticket.task.action === "unhold")) {
                // The submission thread has the single public notice, even when the request came from elsewhere.
                await retireOutput(holder, interaction.message, ticket.edit ? "Changes applied." : "Request handled.").catch(
                    () => {}
                );
            } else if (shared)
                await editMessage(interaction.message, {
                    content: ticket.result ? resultReceipt(ticket.result) + ` · <@${ticket.actor}>`
                        : isSessionAction(ticket.task.action) ? `Timeline review opened privately for <@${ticket.actor}>.`
                        : ticket.plan
                        ? `Settings updated for <@${ticket.actor}>.`
                        : `${rule(ticket.task.action).label} · Confirmed by <@${ticket.actor}>`,
                    components: [],
                    embeds: [],
                    allowedMentions: noPings,
                }).catch(() => {});
        } catch (error) {
            const known = error instanceof RequestError || error instanceof RemovalDenied || error instanceof JobStopped;
            if (!known) console.warn("Staff tool failed", ticket.task.action, error instanceof Error ? error.name : "unknown");
            if (shared)
                await editMessage(interaction.message, {
                    content: error instanceof PreviewNotice ? error.notice : "I couldn’t finish this request. Check the result before trying again.",
                    embeds: [],
                    components: [],
                    allowedMentions: noPings,
                }).catch(() => {});
            await privateText(
                interaction,
                known ? error.message : "I couldn’t finish this request. Check the target before trying again."
            );
        }
    }
}
