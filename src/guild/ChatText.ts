import { MessageType, type Message } from "discord.js";
import { packBySize, MAX_EMBEDS_PER_MESSAGE } from "../review/MessagePacking.js";
/** Text rules of the chat AI (ChatService): what it skips, how history is shown to it, and how its answer is cleaned. */

/** A message containing "!ignore" or "!i" is not answered and is left out of the AI's history. */
export function asksToBeIgnored(content: string): boolean {
    return /!(ignore|i)\b/i.test(content);
}

/** Keep expiring links and private values out of model inputs and short-term memory. */
export function modelText(text: string, limit = 4000) {
    return text
        .replace(/(https?:\/\/[^\s?<>"]+)\?[^\s<>"]+/gi, "$1")
        .replace(/https?:\/\/(?:[a-z]+\.)?discord(?:app)?\.com\/api\/(?:v\d+\/)?webhooks\/[^\s<>"]+/gi, "[webhook]")
        .replace(/\b(?:bearer\s+|(?:token|api[_ -]?key|password)\s*[:=]\s*)[^\s"]+/gi, "[private value]")
        .slice(0, limit);
}

/** An empty string can still have attachments. An excluded message must not be read at all. */
export function discussionText(message: Message, self?: string): string | undefined {
    if ((message.author.bot && (!self || message.author.id !== self)) || message.webhookId || message.system ||
        message.messageSnapshots?.size || ![MessageType.Default, MessageType.Reply].includes(message.type) ||
        /^[!/]/.test(message.content.trim()) || asksToBeIgnored(message.content)) return;
    return modelText(message.content.replace(/\|\|[\s\S]*?(?:\|\||$)/g, "[spoiler]"));
}

/** A history message as the AI reads it: markdown links reduced to their text, cut at 1000 characters. */
export function prepareHistoryContent(content: string): string {
    // replace hyperlinks with the link text
    const linkRegex = /\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g;
    const contentWithoutLinks = content.replace(linkRegex, '$1');

    // if content length is greater than 1000, truncate it
    const maxLength = 1000;
    return contentWithoutLinks.length > maxLength ? contentWithoutLinks.slice(0, maxLength) + '... (truncated)' : contentWithoutLinks;
}

/**
 * The AI's answer made safe to post (after channel names became mentions): no @everyone or @here, no echoed
 * "[n] <@id> said:" prefixes, no "Citations:" lists, trimmed.
 */
export function cleanChatResponse(text: string): string {
    let responseText = text;

    // remove everyone mentions
    responseText = responseText.replace(/@everyone/g, 'everyone');
    responseText = responseText.replace(/@here/g, 'here');

    // Sometimes, the llm will respond with "[n] @LlamaBot said: blabla" or "[n] @LlamaBot replied to [m]: blabla" so we remove that
    const botMentionRegex = /(\[\d+\])*\s*<@!?(\d+)>\s+(said|replied to \[\d+\]):\s+/g;
    responseText = responseText.replace(botMentionRegex, '');

    const citationRegex = /Citations?:\s*(\d+,?\S*)*/gi;
    responseText = responseText.replace(citationRegex, '');

    return responseText.trim();
}

/** Groups embeds, in order, into messages whose embeds total at most maxLength characters (an embed alone may exceed it). */
export function groupEmbedsByLength<T extends { readonly length: number }>(embeds: T[], maxLength: number = 5000): T[][] {
    return packBySize(embeds.map(embed => embed.length), MAX_EMBEDS_PER_MESSAGE, maxLength)
        .map(group => group.map(index => embeds[index]));
}
