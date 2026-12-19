import { createHash } from "node:crypto";
import { ChannelType, escapeMarkdown, PermissionFlagsBits as P, type GuildMember, type TextThreadChannel } from "discord.js";
import { feedbackFor } from "../agent/FeedbackAccess.js";
import { listOrder, publicFeedback } from "../agent/FeedbackDisplay.js";
import { pendingFor } from "../agent/PendingStore.js";
import { getSubmission, getTestingRecord, getThread } from "../agent/ReadTools.js";
import { sessionFileText } from "../crea/SessionAttachment.js";
import type { GuildHolder } from "../GuildHolder.js";
import { hasEditorRole } from "../permissions/Permissions.js";
import { assignmentStamp } from "../review/AssignmentRules.js";
import { submissionTurn } from "../review/TurnSnapshot.js";
import type { Submission } from "../submissions/Submission.js";
import { SubmissionConfigs as C } from "../submissions/SubmissionConfigs.js";
import { admin, canRead } from "./Access.js";
import { RequestError, rule, type Task } from "./Actions.js";

export type Target = { submission: Submission; channel: TextThreadChannel; manage: boolean };

/** Only a channel the requester can read in this guild may resolve to a managed submission. */
export async function resolveTarget(holder: GuildHolder, task: Task, here: string, member: GuildMember): Promise<Target> {
    let id = task.target ?? here;
    const bad = "Choose one accessible submission. Mention the thread or paste its Discord link.";
    if (!/^\d{17,20}$/.test(id)) throw new RequestError(bad);
    const guild = holder.getGuild();
    const fetch = (id: string) => guild.channels.fetch(id, { force: true }).catch(() => null);
    const original = await fetch(id);
    if (!original?.isThread() || original.guildId !== holder.getGuildId() || original.id !== id ||
        !await canRead(holder, member, id)) throw new RequestError(bad);
    if (original.parentId !== holder.getSubmissionsChannelId()) {
        const index = holder.getRepositoryManager().getIndexManager();
        if (!original.parentId || !index.getArchiveChannelIds().includes(original.parentId)) throw new RequestError(bad);
        const linked = await index.getSubmissionIDByPostID(id);
        if (!linked || !/^\d{17,20}$/.test(linked)) throw new RequestError(bad);
        id = linked;
    }
    const channel = id === original.id ? original : await fetch(id);
    if (!channel?.isThread() || channel.type !== ChannelType.PublicThread || channel.id !== id ||
        channel.guildId !== holder.getGuildId() || channel.parentId !== holder.getSubmissionsChannelId()) throw new RequestError(bad);
    const self = guild.members.me;
    const permissions = channel.permissionsFor(member);
    const need = P.ViewChannel | P.ReadMessageHistory | (rule(task.action).change ? P.SendMessagesInThreads : 0n);
    if (!self || !permissions?.has(need) || !channel.permissionsFor(self)?.has(need)) throw new RequestError(bad);
    const manage = admin(member) || permissions.has(P.ManageMessages);
    if (!manage && !hasEditorRole(member, holder)) throw new RequestError("You need staff access in the submission thread.");
    const submission = await holder.getSubmissionsManager().getSubmission(id);
    if (!submission || submission.getId() !== id || submission.getGuildHolder() !== holder) throw new RequestError(bad);
    if (original.id !== id && submission.getConfigManager().getConfig(C.POST)?.threadId !== original.id) {
        throw new RequestError("That archive link is outdated. Open the current submission first.");
    }
    return { submission, channel, manage };
}

export function editorStamp(submission: Submission) {
    const config = submission.getConfigManager();
    return assignmentStamp(config.getConfig(C.ASSIGNED_EDITOR), config.getConfig(C.EDITOR_HISTORY));
}

/** Re-check the exact draft, publication, settings and editor shown in a confirmation. Ignore view counters. */
export function basis(submission: Submission) {
    const c = submission.getConfigManager();
    const material = [
        submission.getId(), submission.getRevisionsManager().getCurrentRevision()?.id, editorStamp(submission),
        c.getConfig(C.STATUS), c.getConfig(C.NAME), c.getConfig(C.ARCHIVE_CHANNEL_ID), c.getConfig(C.POST)?.threadId,
        c.getConfig(C.ON_HOLD), c.getConfig(C.IS_LOCKED), c.getConfig(C.QUIET), c.getConfig(C.ENDORSERS).map(e => e.id),
        c.getConfig(C.AUTHORS), c.getConfig(C.TAGS), c.getConfig(C.CREA_PUBLISH), c.getConfig(C.RELATIONS),
        ...[...c.getConfig(C.ATTACHMENTS) ?? [], ...c.getConfig(C.IMAGES) ?? []].map(f => [f.name, f.hash, f.description, f.timestamp]),
    ];
    return createHash("sha256").update(JSON.stringify(material)).digest("hex");
}

export function targetName(target: Target) {
    const { channel, submission } = target;
    const name = submission.getConfigManager().getConfig(C.NAME) || channel.name;
    return `**${escapeMarkdown(name).slice(0, 140)}** · <#${channel.id}>`;
}

export async function targetView(target: Target, task: Task, member: GuildMember, includeNotes = true): Promise<string> {
    const { submission, channel } = target;
    const holder = submission.getGuildHolder();
    const config = submission.getConfigManager();
    const id = submission.getId();
    const editor = config.getConfig(C.ASSIGNED_EDITOR);
    const assigned = editor ? `Editor <@${editor}>` : "No editor assigned";
    const label = targetName(target);
    const page = task.page ?? 1;
    switch (task.action) {
        case "draft": return getSubmission(holder, id);
        case "discussion": return getThread(holder, id);
        case "sources": {
            const origin = config.getConfig(C.CONVERSATION);
            if (!origin) return "This submission didn’t come from a conversation.";
            const lines = [label, `${origin.messages.length} original messages · requested by <@${origin.requestedBy}> · page ${page}`];
            const start = (page - 1) * 12;
            const access = new Map<string, boolean>();
            const evidence = new Set(origin.evidence);
            for (const [i, messageId] of origin.messages.slice(start, start + 12).entries()) {
                const source = origin.messageChannels?.[messageId] ?? origin.channelId;
                if (!access.has(source)) access.set(source, await canRead(holder, member, source));
                if (!access.get(source)) { lines.push("• Source unavailable"); continue; }
                const link = `https://discord.com/channels/${holder.getGuildId()}/${source}/${messageId}`;
                lines.push(`[Message ${start + i + 1}](<${link}>)${evidence.has(messageId) ? " · cited by draft" : ""}`);
            }
            if (origin.messages.length > start + 12) lines.push(`Use “sources page:${page + 1}” for the next page.`);
            return lines.join("\n");
        }
        case "testing": return getTestingRecord(holder, id);
        case "pending": {
            const pending = pendingFor(submission, member.id, true);
            return [label, `${pending.length} pending. Open the panel to review or apply them.`,
                ...pending.slice((page - 1) * 12, page * 12).map(x => `• ${x.kind} · ${escapeMarkdown(x.summary)}`)].join("\n");
        }
        case "feedback": {
            const items = listOrder(feedbackFor(submission).filter(item => item.state === "open"));
            return [label, `${items.length} open feedback ${items.length === 1 ? "item" : "items"}`, ...items.slice((page - 1) * 10, page * 10)
                .map(item => `• ${publicFeedback(item, holder.getGuildId(), id)}`)].join("\n");
        }
        case "files": {
            const uploads = config.getConfig(C.ATTACHMENTS) ?? [];
            const images = config.getConfig(C.IMAGES) ?? [];
            const lines = [
                ...uploads.map(file => `• ${escapeMarkdown(file.name)} ${sessionFileText(file, true)}`),
                ...images.map(image => `• ${escapeMarkdown(image.name)} · image`),
            ];
            return [label, `${uploads.length} attachments · ${images.length} images`, ...lines.slice((page - 1) * 12, page * 12)].join("\n");
        }
        case "editor": {
            const candidates = await holder.getEditorRotation().candidates(submission, channel);
            const history = config.getConfig(C.EDITOR_HISTORY);
            return [label, assigned, ...history.slice(-3).reverse().map(item =>
                `• ${item.action} <t:${Math.floor(item.at / 1000)}:R>${includeNotes && item.note ? " · " + escapeMarkdown(item.note) : ""}`),
                "**Available editors**", ...candidates.slice((page - 1) * 10, page * 10).map(e =>
                    `<@${e.id}> · ${e.active} open${e.limit !== null ? " of " + e.limit : ""}${e.interested ? " · follows this category" : ""}`),
                candidates.length ? "Use “assign” or “hand off” and mention an editor." : "No eligible editor has spare capacity."].join("\n");
        }
        case "status": {
            const state = await submissionTurn(submission);
            const panel = config.getConfig(C.STATUS_MESSAGE_ID);
            return [label, `${config.getConfig(C.STATUS)} · ${assigned}`, state.line,
                ...state.needs.map(item => "• " + item), panel && `[Open the panel](<${channel.url}/${panel}>)`].filter(Boolean).join("\n");
        }
        default: throw new RequestError("Choose a submission view.");
    }
}
