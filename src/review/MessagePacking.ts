/**
 * Fitting embeds into Discord messages: at most 10 embeds and 6,000 characters of embed text per message. Pure.
 */

export const MAX_EMBEDS_PER_MESSAGE = 10;
export const MAX_EMBED_CHARS_PER_MESSAGE = 6000;

/** The parts of an embed Discord counts towards the 6,000 characters (an APIEmbed has this shape). */
export type EmbedText = {
    title?: string;
    description?: string;
    footer?: { text: string };
    author?: { name: string };
    fields?: readonly { name: string; value: string }[];
};

/** The characters of an embed that count towards a message's limit. */
export function embedChars(embed: EmbedText): number {
    let chars = (embed.title?.length ?? 0) + (embed.description?.length ?? 0) + (embed.footer?.text.length ?? 0) + (embed.author?.name.length ?? 0);
    for (const field of embed.fields ?? []) chars += field.name.length + field.value.length;
    return chars;
}

/**
 * Splits items of the given sizes into consecutive groups, each at most `maxItems` long and at most `maxChars` in
 * total; an item larger than `maxChars` on its own gets a group of its own. Returns the indices of each group.
 */
export function packBySize(sizes: readonly number[], maxItems = MAX_EMBEDS_PER_MESSAGE, maxChars = MAX_EMBED_CHARS_PER_MESSAGE): number[][] {
    const groups: number[][] = [];
    let group: number[] = [];
    let total = 0;
    sizes.forEach((size, index) => {
        if (group.length > 0 && (group.length >= maxItems || total + size > maxChars)) {
            groups.push(group);
            group = [];
            total = 0;
        }
        group.push(index);
        total += size;
    });
    if (group.length > 0) groups.push(group);
    return groups;
}

export const MAX_CONTENT = 2000;
export const MAX_DESCRIPTION = 4096;
export const MAX_FIELD_VALUE = 1024;
export const MAX_FIELDS = 25;
export const MAX_COMPONENTS = 40;
export const MAX_DISPLAY_TEXT = 4000;

/** Keep UTF-16 pairs together. Discord and discord.js count JS code units in their input limits. */
export function safeEnd(text: string, end: number): number {
    if (end > 0 && end < text.length && /[\ud800-\udbff]/.test(text[end - 1]) && /[\udc00-\udfff]/.test(text[end])) return end - 1;
    return end;
}

/**
 * Lossless boundaries for messages, embeds and editable Markdown. Prefer whole lines, then words. Keep a
 * masked link, mention or raw URL in one piece whenever it fits. Never add a hyphen or drop the separator.
 */
export function splitText(text: string, max = MAX_CONTENT): string[] {
    if (!Number.isInteger(max) || max < 2) throw new RangeError("A text part must fit a Unicode code point.");
    if (!text) return [];
    if (text.length <= max) return [text];
    const spans: {from:number;to:number}[] = [];
    const tokens = /\[[^\]\n]{1,512}\]\((?:<https?:\/\/[^>\s]+>|https?:\/\/[^\s)]+)\)|<[^<>\s]+>|https?:\/\/[^\s<>]+/gi;
    for (const match of text.matchAll(tokens)) {
        if (match[0].length <= max) spans.push({from:match.index,to:match.index + match[0].length});
    }
    let start = 0, token = 0;
    const parts: string[] = [];
    while (start + max < text.length) {
        const end = safeEnd(text, start+max);
        const window = text.slice(start,end);
        const line = window.lastIndexOf("\n") + 1;
        const word = window.lastIndexOf(" ") + 1;
        let cut = start + (line > max/3 ? line : word > max/3 ? word : window.length);
        while (token < spans.length && spans[token].to <= cut) token++;
        const span = spans[token];
        if (span && span.from < cut && span.to > cut) {
            cut = span.to <= end ? span.to : span.from;
        }
        // A token longer than a page may be split, but always advance by at least one code point.
        cut = cut <= start ? end : cut;
        parts.push(text.slice(start,cut));
        start = cut;
    }
    if (start < text.length) parts.push(text.slice(start));
    return parts;
}
