import { MessageType, type Message } from "discord.js";
import type { GuildHolder } from "../GuildHolder.js";
import { getMoveConvoData } from "../support/MoveConvoTool.js";
import {
    ConversationError, conversationRequest, safeText, selectMessages, sourceRange, type Range, type Request, type SourceMessage,
} from "./ConversationRules.js";

/** A snapshot of an eligible message. Only real uploads can be copied. No embeds, forwards or linked pages. */
export function snapshot(message: Message): SourceMessage {
    return {
        id: message.id, authorId: message.author.id, at: message.createdTimestamp, text: safeText(message.content),
        files: [...message.attachments.values()].filter(file => !file.spoiler && !/^SPOILER_/i.test(file.name))
            .map(({ id, name, url, size, spoiler }) => ({ id, name, url, size, spoiler })),
    };
}

export function selectionFor(holder: GuildHolder, command: Message<true>, request: Request, managed: boolean): Range {
    return sourceRange({
        request, guild: command.guildId, channel: command.channelId, command: command.id, thread: command.channel.isThread(),
        managed, reply: command.reference,
        marks: request.selection === "marked" ? getMoveConvoData(holder.getBot(), command.author.id, command.channelId) : undefined,
    });
}

export async function readConversation(command: Message<true>, range: Range): Promise<SourceMessage[]> {
    const before = range.end ? String(BigInt(range.end) + 1n) : command.id;
    const fetched = await command.channel.messages.fetch({ before, limit: 100, cache: false }).catch(() => null);
    if (!fetched) throw new ConversationError("I couldn’t read the earlier messages. Check my access to channel history.");
    const messages: SourceMessage[] = [];
    for (const message of fetched.values()) {
        if (message.channelId !== command.channelId || message.guildId !== command.guildId || BigInt(message.id) >= BigInt(command.id) ||
            message.author.bot || message.webhookId || message.system || message.messageSnapshots?.size ||
            (message.type !== MessageType.Default && message.type !== MessageType.Reply) ||
            /^[!/]/.test(message.content.trim()) ||
            conversationRequest(message.content, command.client.user.id, command.guild.members.me?.roles.botRole?.id)) continue;
        const row = snapshot(message);
        if (row.text || row.files.length) messages.push(row);
    }
    return selectMessages(messages, range, command.createdTimestamp, fetched.size === 100);
}

/** A withdrawn command or an edited/deleted source message must not be transferred while drafting. */
export async function confirmConversation(command: Message<true>, originalContent: string, rows: readonly SourceMessage[]): Promise<void> {
    const current = await command.channel.messages.fetch({ message: command.id, force: true, cache: false }).catch(() => null);
    if (!current || current.content !== originalContent || current.author.id !== command.author.id) {
        throw new ConversationError("The request was changed or removed. Please ask again.");
    }
    const selected = await readConversation(command, { start: rows[0].id, end: rows.at(-1)!.id });
    if (selected.length !== rows.length || selected.some((row, i) => {
        const previous = rows[i];
        return row.id !== previous.id || row.authorId !== previous.authorId || row.text !== previous.text ||
            row.files.length !== previous.files.length || row.files.some((file, j) => file.id !== previous.files[j].id || file.name !== previous.files[j].name);
    })) throw new ConversationError("The discussion changed while I was preparing it. Please check the messages and ask again.");
}
