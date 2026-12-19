import { explicitlyMentions } from "../guild/ChatStart.js";

export const MAX_MESSAGES = 50;
const RECENT = 20;
const HALF_HOUR = 30 * 60_000;
const GAP = 10 * 60_000;
const ID = /^\d{17,20}$/;

export type Request = {
    selection: "recent" | "marked" | "thread" | number;
    title?: string;
    link?: { guild: string; channel: string; message: string };
};

/** A request is explicit, outside a quote or code block. A model never decides whether the bot may create a thread. */
export function conversationRequest(content: string, botId: string, roleId?: string | null): Request | null {
    if (!explicitlyMentions(content, botId, roleId)) return null;
    const tokens = [`<@${botId}>`, `<@!${botId}>`, ...(roleId ? [`<@&${roleId}>`] : [])];
    let text = content.trim().replace(/^(?:hey|hi|hello)[, ]+/i, "");
    const mention = tokens.find(value => text.startsWith(value) || text.endsWith(value));
    if (!mention) return null;
    text = (text.startsWith(mention) ? text.slice(mention.length) : text.slice(0, -mention.length))
        .replace(/^[\s,!:—-]+/, "").replace(/\s+/g, " ").trim();
    const titleMatch = text.match(/\s+(?:title\s*:|called|named)\s*(.+)$/i);
    const title = titleMatch?.[1].replace(/^["“]|["”]$/g, "").trim();
    if (titleMatch) text = text.slice(0, titleMatch.index);
    text = text.replace(/[.!?]+$/, "").replace(/(?:,?\s+please)$/i, "")
        .replace(/^(?:please[ ,]+)?(?:(?:can|could|would|will) you )?(?:please[ ,]+)?/i, "").trim();
    const link = text.match(/\s+from\s+<?https:\/\/(?:www\.|canary\.|ptb\.)?discord\.com\/channels\/(\d{17,20})\/(\d{17,20})\/(\d{17,20})>?$/i);
    if (link) text = text.slice(0, link.index);
    const range = text.match(/\s+(?:from |using |for |of |based on )?(?:the |this |these |our )?(?:(last|past|previous)\s+(\d+)\s+messages?|(marked|selected)\s+(?:messages|conversation|range)|(thread)|conversation|chat|discussion|messages|convo|post|build|design|device|this|here)$/i);
    let verb = text;
    if (range) verb = text.slice(0, range.index);
    const create = /^(?:make|start|create|draft|open|file|generate|prepare|write up) (?:me )?(?:a |an |the )?(?:new )?(?:archive )?submission(?: automatically)?$/i;
    const submit = /^submit (?:this|these|it)(?: (?:conversation|chat|thread|discussion|messages|post|build|design|device))?(?: (?:for review|to the archive|as (?:a )?(?:new )?submission))?$/i;
    const convert = /^(?:turn|make|convert) (?:this|these|it)(?: (?:conversation|chat|thread|discussion|messages|post|build|design|device))? into (?:a )?(?:new )?submission$/i;
    if (!create.test(verb) && !submit.test(text) && !convert.test(text) && !/^(?:submit|new submission)$/i.test(verb)) return null;
    return {
        selection: range?.[2] ? Number(range[2]) : range?.[3] ? "marked" : range?.[4] ? "thread" : "recent",
        ...(title ? { title } : {}),
        ...(link ? { link: { guild: link[1], channel: link[2], message: link[3] } } : {}),
    };
}

export type SourceMessage = {
    id: string; authorId: string; at: number; text: string; relayed?: boolean; channelId?: string;
    files: { id: string; name: string; url: string; size: number; spoiler: boolean }[];
};
export type Range = { start?: string; end?: string; count?: number; thread?: boolean };
export class ConversationError extends Error {}
/** A valid selection that needs paging and an editor preview. */
export class NeedsImport extends ConversationError {}

/** Determine the bounds before reading history. Never widen an invalid explicit selection to the latest chat. */
export function sourceRange(input: {
    request: Request; guild: string; channel: string; command: string; thread: boolean; managed: boolean;
    reply?: { guildId?: string; channelId?: string; messageId?: string } | null;
    marks?: { startMessageId?: string; endMessageId?: string };
}): Range {
    const { request, guild, channel, command, thread, reply, marks } = input;
    const wrongChannel = "Choose messages in this same channel or thread.";
    let range: Range = {};
    if (request.link) {
        if (request.link.guild !== guild || request.link.channel !== channel) throw new ConversationError(wrongChannel);
        range.start = request.link.message;
    } else if (request.selection === "marked") {
        if (!marks?.startMessageId || !marks.endMessageId) throw new ConversationError("Mark the first and last messages in this channel, then try again.");
        range = { start: marks.startMessageId, end: marks.endMessageId };
    } else if (typeof request.selection === "number") {
        if (request.selection < 1 || request.selection > MAX_MESSAGES) throw new ConversationError(`Choose between 1 and ${MAX_MESSAGES} messages.`);
        range.count = request.selection;
    } else if (reply?.messageId) {
        if (reply.guildId && reply.guildId !== guild || reply.channelId && reply.channelId !== channel) throw new ConversationError(wrongChannel);
        range.start = reply.messageId;
    } else if (input.managed) {
        throw new ConversationError("Reply to the first message of the new discussion, or specify a message count.");
    } else if (request.selection === "thread" && !thread) {
        throw new ConversationError("Use this in a thread, or reply to the first message of the conversation.");
    } else if (thread) {
        range.thread = true;
    }
    if ([range.start, range.end].some(id => id !== undefined && (!ID.test(id) || BigInt(id) >= BigInt(command))) ||
        (range.start && range.end && BigInt(range.start) > BigInt(range.end))) throw new ConversationError("Choose a valid earlier conversation, in order.");
    return range;
}

/** Only human messages are eligible. An implicit channel selection stops at a gap in the conversation. */
export function selectMessages(messages: readonly SourceMessage[], range: Range, now: number, hitFetchLimit = false): SourceMessage[] {
    let selected = [...messages].filter(row => (!range.start || BigInt(row.id) >= BigInt(range.start)) &&
        (!range.end || BigInt(row.id) <= BigInt(range.end))).sort((a, b) => BigInt(a.id) < BigInt(b.id) ? -1 : 1);
    if ((range.start && selected[0]?.id !== range.start) || (range.end && selected.at(-1)?.id !== range.end)) {
        throw new ConversationError("I couldn't read the selected endpoints. Reply to a recent message written by a person.");
    }
    if (range.count) {
        if (selected.length < range.count) throw new ConversationError(`I found only ${selected.length} eligible messages. Choose a smaller count.`);
        selected = selected.slice(-range.count);
    } else if (!range.start && !range.thread) {
        const recent: SourceMessage[] = [];
        let previous = now;
        for (const message of selected.reverse()) {
            if (recent.length >= RECENT || now - message.at > HALF_HOUR || (recent.length && previous - message.at > GAP)) break;
            recent.push(message);
            previous = message.at;
        }
        selected = recent.reverse();
    }
    if (!selected.length) throw new ConversationError("I couldn't find a recent conversation. Reply to its first message, or specify the last few messages.");
    if ((range.thread && hitFetchLimit) || selected.length > MAX_MESSAGES) throw new ConversationError(`Choose up to ${MAX_MESSAGES} messages. Reply to a later message or specify a count.`);
    return selected;
}

export function sourceKey(channelId: string, selected: readonly SourceMessage[], range: Range): string {
    // Repeating an unanchored command after the bot replied should still refer to the last human contribution.
    const from = range.start ?? (range.thread || range.count ? selected[0].id : selected.at(-1)!.id);
    return `${channelId}/${from}${range.end ? "/" + range.end : ""}`;
}

/** Remove live mentions, invitation and download links from quoted text before drafting or posting it. */
export function safeText(text: string): string {
    return text.replace(/\|\|[\s\S]*?(?:\|\||$)/g, "")
        .replace(/https?:\/\/\S+|(?:www\.)?discord\.gg\/\S+/gi, "")
        .replace(/<[@#][!&]?\d+>|@(?:everyone|here)\b/gi, "")
        .replace(/[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, " ")
        .replace(/\s+/g, " ").trim();
}

export function safeTitle(text: string): string {
    return safeText(text).replace(/[<>@\x60*#|\\]/g, "").replace(/^[\s:.-]+/, "").slice(0, 95).trim();
}
