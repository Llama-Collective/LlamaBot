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
