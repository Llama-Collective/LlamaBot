import { createHash } from "node:crypto";
import {
    ChannelType, MessageFlags, MessageType, PermissionFlagsBits as P,
    type ButtonInteraction, type GuildTextBasedChannel, type Message,
} from "discord.js";
import type { GuildHolder } from "../GuildHolder.js";
import { compatibleAudience } from "../conversation/ConversationAccess.js";
import { noPings } from "../staff/Access.js";
import { JobStopped, withJob, type Job } from "../staff/Jobs.js";
import { getMoveConvoData, removeMoveConvoData } from "./MoveConvoTool.js";
import { historyPages } from "../utils/HistoryPages.js";
import { Notifier } from "../notify/Notifier.js";
import { answerEphemeral } from "../interaction/Reply.js";

type Stamp = { id: string; hash: string };
type Copy = { original: Stamp; parts: Stamp[]; complete: boolean };
export type MoveTicket = {
    destination: string; webhook: string; prompt: string; copies: Copy[]; failed: number;
};
export class MoveError extends Error {}

export async function moveChannels(holder: GuildHolder, user: string, from: string, to: string) {
    const guild = holder.getGuild();
    const [source, destination, member] = await Promise.all([
        guild.channels.fetch(from, { force: true }), guild.channels.fetch(to, { force: true }),
        guild.members.fetch({ user, force: true }),
    ]);
    const me = guild.members.me;
    const read = P.ManageMessages | P.ViewChannel | P.ReadMessageHistory;
    if (!me || member.user.bot || member.id !== user || !source || !destination || source.id !== from || destination.id !== to ||
        source.guildId !== guild.id || destination.guildId !== guild.id || from === to ||
        !source.isTextBased() || source.isVoiceBased() || !destination.isSendable() || destination.isVoiceBased() ||
        source.type === ChannelType.PrivateThread || destination.type === ChannelType.PrivateThread ||
        (source.isThread() && (source.archived || source.locked)) || (destination.isThread() && (destination.archived || destination.locked))) {
        throw new MoveError("Choose two different open text channels or public threads in this server.");
    }
    const src = source.isThread() ? source.parent : source;
    const dst = destination.isThread() ? destination.parent : destination;
    const send = destination.isThread() ? P.SendMessagesInThreads : P.SendMessages;
    if (!src || !dst || !source.permissionsFor(member)?.has(read) || !source.permissionsFor(me)?.has(read) ||
        !destination.permissionsFor(member)?.has(read | send) || !destination.permissionsFor(me)?.has(read | send) ||
        !dst.permissionsFor(me)?.has(P.ManageWebhooks) ||
        !compatibleAudience(src, dst) || !compatibleAudience(dst, src)) {
        throw new MoveError("Use channels with matching readers. We both need Manage Messages and history access in both, and I need Manage Webhooks at the destination.");
    }
    return { source, destination, parent: dst };
}

/** Persist neither message bodies nor expiring attachment URLs in the confirmation ticket. */
export function stamp(message: Message): Stamp {
    const identity = [message.guildId, message.channelId, message.author.id, message.webhookId, message.content,
        message.editedTimestamp, message.pinned, message.hasThread, message.stickers.size, !!message.poll,
        [...message.attachments.values()].map(a => [a.id, a.name, a.size, a.description, a.spoiler])];
    return { id: message.id, hash: createHash("sha256").update(JSON.stringify(identity)).digest("hex") };
}

function eligible(message: Message) {
    return !message.author.bot && !message.webhookId && !message.system && !message.messageSnapshots.size &&
        !message.pinned && !message.hasThread && message.id !== message.channelId && !message.poll &&
        !message.stickers.size && !message.components.length && (message.content || message.attachments.size) &&
        [MessageType.Default, MessageType.Reply].includes(message.type);
}

/** Preserve exact whitespace and avoid splitting a Unicode code point. */
function parts(text: string): string[] {
    const chunks = [""];
    for (const ch of text) {
        if (chunks.at(-1)!.length + ch.length > 2000) chunks.push("");
        chunks[chunks.length - 1] += ch;
    }
    return chunks;
}

function sameFiles(a: Message, b: Message): boolean {
    const files = (m: Message) => [...m.attachments.values()].map(f => [f.name, f.size, f.description, f.spoiler]);
    return JSON.stringify(files(a)) === JSON.stringify(files(b));
}

export async function copyMove(holder: GuildHolder, job: Job, user: string, from: string, to: string, first: string, last: string): Promise<MoveTicket> {
    if (BigInt(first) > BigInt(last)) throw new MoveError("Mark the start before the end.");
    const { source, destination, parent } = await moveChannels(holder, user, from, to);
    const originals: Message[] = [];
    let sawFirst = false, sawLast = false;
    for await (const page of historyPages(source, String(BigInt(last) + 1n), first)) {
        job.progress("Reading marked messages", originals.length);
        for (const message of page) {
            if (message.id === first) sawFirst = true;
            if (message.id === last) sawLast = true;
            if (eligible(message)) originals.push(message);
        }
    }
    if (!sawFirst || !sawLast || !originals.length) throw new MoveError("Check both markers and select movable messages from people.");
    job.progress("Copying", 0, originals.length);
    const webhook = await parent.createWebhook({ name: "LlamaBot MoveConvo Tool" });
    const ticket: MoveTicket = { destination: to, webhook: webhook.id, prompt: "", copies: [], failed: 0 };
    try {
        for (const original of originals.reverse()) {
            job.checkpoint();
            const copy: Copy = { original: stamp(original), parts: [], complete: false };
            ticket.copies.push(copy);
            const chunks = parts(original.content);
            for (const [index, content] of chunks.entries()) {
                job.checkpoint();
                const end = index === chunks.length - 1;
                const sent = await Notifier.webhook("move-convo", webhook, {
                    threadId: destination.isThread() ? destination.id : undefined,
                    username: original.author.displayName || original.author.username,
                    avatarURL: original.author.displayAvatarURL(), content, allowedMentions: noPings,
                    files: end ? [...original.attachments.values()].map(a => ({
                        attachment: a.url, size: a.size, name: a.name, description: a.description ?? undefined,
                    })) : undefined,
                    flags: MessageFlags.SuppressNotifications,
                }).catch(() => null);
                if (!sent || sent.channelId !== to || sent.guildId !== holder.getGuildId() || sent.webhookId !== webhook.id) break;
                copy.parts.push(stamp(sent));
                if (sent.content !== content || (end ? !sameFiles(original, sent) : sent.attachments.size !== 0)) break;
                if (end) copy.complete = true;
            }
            if (!copy.complete) ticket.failed++;
            job.progress("Copying", ticket.copies.length, originals.length);
        }
        return ticket;
    } finally {
        await webhook.delete().catch(() => console.warn("Could not retire the temporary move webhook."));
    }
}

async function fresh(channel: GuildTextBasedChannel, saved: Stamp) {
    const message = await channel.messages.fetch({ message: saved.id, cache: false, force: true }).catch(() => null);
    if (!message || message.id !== saved.id || message.channelId !== channel.id || message.guildId !== channel.guildId ||
        message.pinned || message.hasThread || stamp(message).hash !== saved.hash) return null;
    return message;
}

/**
 * The only staff exception to the removal limit. A move never consumes an arbitrary list of message ids.
 * Confirm requires all parts at the destination, undo requires the exact original at the source.
 */
export async function finishMove(holder: GuildHolder, interaction: ButtonInteraction, undo: boolean): Promise<void> {
    const user = interaction.user.id, from = interaction.channelId;
    const data = getMoveConvoData(holder.getBot(), user, from);
    const ticket = data?.ticket;
    if (!ticket || !interaction.inGuild() || interaction.guildId !== holder.getGuildId() ||
        !interaction.message.flags.has(MessageFlags.Ephemeral) || interaction.message.id !== ticket.prompt ||
        !interaction.memberPermissions.has(P.ManageMessages) || (!undo && ticket.failed)) {
        return answerEphemeral(interaction, "This move is unavailable. Check access or start a fresh move.");
    }
    // Consume before the first await so Confirm and Undo cannot both win.
    removeMoveConvoData(holder.getBot(), user, from);
    await interaction.deferUpdate();
    let done = 0;
    let reason = "";
    try {
        await withJob(holder, { kind: undo ? "Undo move" : "Move conversation", owner: user, channel: from }, async job => {
            for (const [i, copy] of ticket.copies.entries()) {
                job.progress("Checking both copies", i, ticket.copies.length);
                const { source, destination } = await moveChannels(holder, user, from, ticket.destination);
                const original = await fresh(source, copy.original);
                if (!original || !eligible(original) || !copy.parts.length || (!undo && !copy.complete)) continue;
                const verified: Message[] = [];
                for (const saved of copy.parts) {
                    const part = await fresh(destination, saved);
                    if (!part || part.webhookId !== ticket.webhook) break;
                    verified.push(part);
                }
                if (verified.length !== copy.parts.length) continue;
                if (!undo && (verified.map(m => m.content).join("") !== original.content || !sameFiles(original, verified.at(-1)!))) continue;
                await job.commit(async () => {
                    if (undo) {
                        for (const part of verified) await part.delete();
                    } else {
                        await original.delete();
                    }
                });
                done++;
            }
        });
    } catch (error) {
        reason = error instanceof MoveError || error instanceof JobStopped ? error.message : "Stopped because a message or channel could not be verified.";
    }
    await interaction.editReply({
        content: `${reason} ${undo ? "Undid" : "Moved"} ${done} of ${ticket.copies.length} messages. Unverified pairs were left in place.`.trim(),
        components: [], allowedMentions: noPings,
    });
}
