/** Text rules of the chat AI (ChatService): what it skips, how history is shown to it, and how its answer is cleaned. */

/** A message containing "!ignore" or "!i" is not answered and is left out of the AI's history. */
export function asksToBeIgnored(content: string): boolean {
    return /!(ignore|i)\b/i.test(content);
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
    const embedSplit: T[][] = [];
    const currentChunkEmbeds: T[] = [];
    let currentChunkLength = 0;
    for (const embed of embeds) {
        const embedLength = embed.length;
        if (currentChunkLength + embedLength > maxLength) {
            embedSplit.push([...currentChunkEmbeds]);
            currentChunkEmbeds.length = 0;
            currentChunkLength = 0;
        }
        currentChunkEmbeds.push(embed);
        currentChunkLength += embedLength;
    }
    if (currentChunkEmbeds.length > 0) {
        embedSplit.push([...currentChunkEmbeds]);
    }
    return embedSplit;
}
