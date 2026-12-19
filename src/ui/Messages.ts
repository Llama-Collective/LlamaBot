import { EmbedBuilder, MessageFlags, type APIEmbed, type InteractionReplyOptions, type JSONEncodable } from "discord.js";
import {
    embedChars,
    packBySize,
    splitText,
    MAX_CONTENT,
    MAX_DESCRIPTION,
    MAX_EMBED_CHARS_PER_MESSAGE,
    MAX_FIELD_VALUE,
    MAX_FIELDS,
} from "../review/MessagePacking.js";
import { truncateStringWithEllipsis } from "../utils/StringUtils.js";

export type EmbedSource = APIEmbed | JSONEncodable<APIEmbed>;
const partsOf = (text: string, size: number) => splitText(text, size).filter((part) => part.trim());
const shorten = truncateStringWithEllipsis;

/** Validate raw data before discord.js serializes it. Discord drops later embeds that reuse the same URL. */
export function splitEmbed(source: EmbedSource): APIEmbed[] {
    const data = source instanceof EmbedBuilder ? source.data : "toJSON" in source ? source.toJSON() : source;
    const { title, description, author, footer, fields, ...rest } = data;
    const pages: APIEmbed[] = [{ ...rest }];
    const first = pages[0];
    const current = () => pages[pages.length - 1];
    const next = () => {
        pages.push({ color: data.color });
    };
    if (title) first.title = shorten(title, 256);
    if (author) first.author = { ...author, name: shorten(author.name, 256) };
    for (const [i, part] of partsOf(description ?? "", MAX_DESCRIPTION).entries()) {
        if (i) next();
        current().description = part;
    }
    for (const field of fields ?? []) {
        const name = shorten(field.name || "Details", 256);
        for (const [i, value] of partsOf(field.value || "—", MAX_FIELD_VALUE).entries()) {
            const label = i ? shorten(name, 240) + " (continued)" : name;
            if (
                (current().fields?.length ?? 0) === MAX_FIELDS ||
                embedChars(current()) + label.length + value.length > MAX_EMBED_CHARS_PER_MESSAGE
            )
                next();
            (current().fields ??= []).push({ ...field, name: label, value });
        }
    }
    if (footer) {
        const text = shorten(footer.text, 2048);
        if (embedChars(current()) + text.length > MAX_EMBED_CHARS_PER_MESSAGE) next();
        current().footer = { ...footer, text };
    }
    return pages;
}

export function embedGroups(embeds: readonly EmbedSource[]) {
    const pages = embeds.flatMap(splitEmbed);
    return packBySize(pages.map(embedChars)).map((group) => group.map((i) => pages[i]));
}

/** Files, prompts and buttons belong to just one response, after the text the reader needs to see. */
export function privateParts(
    content: string,
    options: Omit<InteractionReplyOptions, "content" | "flags"> = {}
): InteractionReplyOptions[] {
    const text = partsOf(content, MAX_CONTENT);
    const embeds = embedGroups(options.embeds ?? []);
    const n = Math.max(1, text.length, embeds.length);
    const { embeds: original, ...other } = options;
    return Array.from({ length: n }, (_, i) => ({
        allowedMentions: { parse: [] },
        ...(i === n - 1 ? other : {}),
        ...(original && i >= n - embeds.length ? { embeds: embeds[i - (n - embeds.length)] } : {}),
        ...(i < text.length ? { content: text[i] } : {}),
        flags: MessageFlags.Ephemeral,
    }));
}
