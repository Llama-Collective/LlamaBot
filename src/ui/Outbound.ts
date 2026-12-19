import { stat } from "node:fs/promises";
import { isDeepStrictEqual } from "node:util";
import {
    AttachmentBuilder,
    MessageFlags,
    MessageFlagsBitField,
    MessagePayload,
    type APIEmbed,
    type BaseMessageOptions,
    type MessageEditOptions,
    type MessageMentionOptions,
} from "discord.js";
import { MAX_CONTENT, splitText } from "../review/MessagePacking.js";
import { formatSize, truncateStringWithEllipsis } from "../utils/StringUtils.js";
import {
    checkComponents,
    checkText,
    DEFAULT_UPLOAD_BYTES,
    MAX_APPLIED_TAGS,
    MAX_FILES,
    MAX_MENTIONS,
    MAX_REQUEST_BYTES,
    MAX_THREAD_NAME,
    MEDIA_DESCRIPTION,
    requireLimit,
} from "./DiscordLimits.js";
import { embedGroups, readEmbed } from "./Messages.js";

/** Shared by interaction answers, channel posts, webhooks and in-place edits. */
type Body = Omit<BaseMessageOptions, "content"> & {
    content?: string | null;
    flags?: unknown;
    ephemeral?: boolean;
    attachments?: readonly unknown[];
    username?: string;
    threadName?: string;
    appliedTags?: readonly string[];
    stickers?: readonly unknown[];
    poll?: unknown;
};
export type OutboundMessage = Body | string;
type Input = OutboundMessage | MessagePayload;
type FileLike = NonNullable<Body["files"]>[number];
export type Delivery = "split" | "single" | "exact";
const quiet = { parse: [] as never[], repliedUser: false };
const shorten = truncateStringWithEllipsis;

export function messageFlags(flags: unknown): number {
    return flags == null ? 0 : MessageFlagsBitField.resolve(flags as ConstructorParameters<typeof MessageFlagsBitField>[0]);
}

function checkMentions(allowed?: MessageMentionOptions) {
    for (const kind of ["users", "roles"] as const) {
        const ids = allowed?.[kind];
        if (!ids?.length) continue;
        requireLimit(
            ids.length <= MAX_MENTIONS && !allowed?.parse?.includes(kind),
            "Limit mentions to 100 people and 100 roles. Use either a list or automatic mentions for each."
        );
    }
}

export function checkThread(name: string | undefined, tags?: readonly string[]) {
    checkText(name, MAX_THREAD_NAME, "The thread name", true);
    if (tags)
        requireLimit(
            tags.length <= MAX_APPLIED_TAGS && new Set(tags).size === tags.length,
            "Choose at most five different forum tags."
        );
}

/** discord.js appends the new file metadata to attachments during resolveBody. Never reuse that mutated array. */
async function prepareFiles(body: Body, fileLimit: number) {
    const retained = body.attachments ?? [];
    const uploads = body.files ?? [];
    requireLimit(
        uploads.length + retained.length <= MAX_FILES,
        "Discord allows ten attachments per message, including files already attached. Choose fewer files."
    );
    for (const existing of retained) {
        const description = (existing as { description?: string }).description;
        requireLimit(!description || description.length <= MEDIA_DESCRIPTION, "File descriptions must fit in 1,024 characters.");
    }
    if (!uploads.length) return body;
    const files: FileLike[] = [];
    // Account for JSON, the multipart boundaries and the per-file headers as well as the file data.
    let total =
        2048 +
        Buffer.byteLength(
            JSON.stringify({
                content: body.content,
                embeds: body.embeds,
                components: body.components,
                mentions: body.allowedMentions,
                attachments: retained,
                username: body.username,
                thread: body.threadName,
            })
        );
    for (const upload of uploads) {
        const file = upload as { attachment?: unknown; size?: number; name?: string; description?: string };
        const source = file.attachment ?? upload;
        const description = file.description && shorten(file.description, MEDIA_DESCRIPTION, "…");
        let size: number,
            output = upload;
        if (Buffer.isBuffer(source)) size = source.byteLength;
        else if (typeof source === "string" && !/^https?:\/\//i.test(source)) size = (await stat(source)).size;
        else if (typeof source === "string" && typeof file.size === "number") size = file.size;
        else {
            // For streams or a URL without Discord size metadata, resolve once, then send the same bytes.
            const raw = await MessagePayload.resolveFile(upload as Parameters<typeof MessagePayload.resolveFile>[0]);
            requireLimit(Buffer.isBuffer(raw.data), "Couldn’t determine the size of this upload. Attach a local file instead.");
            size = raw.data.byteLength;
            output = { attachment: raw.data, name: raw.name, description };
        }
        if (description !== file.description && output === upload) {
            output = { attachment: source, name: file.name, description } as FileLike;
        }
        requireLimit(
            Number.isSafeInteger(size) && size >= 0 && size <= fileLimit,
            `A file is above the ${formatSize(fileLimit)} upload limit. Use a smaller file or share a link.`
        );
        total += size + 1024 + Buffer.byteLength(JSON.stringify({ name: file.name, description }));
        requireLimit(total <= MAX_REQUEST_BYTES, "These files exceed Discord’s 25 MiB request limit. Send them separately.");
        files.push(output);
    }
    return { ...body, files, ...(body.attachments ? { attachments: [...body.attachments] } : {}) };
}

function plainText(embed: APIEmbed) {
    return [
        embed.author?.name,
        embed.title,
        embed.url,
        embed.description,
        ...(embed.fields ?? []).flatMap((field) => [field.name, field.value]),
        embed.footer?.text,
    ]
        .filter(Boolean)
        .join("\n");
}

/** A tracked post or edit must still have one Discord ID. Keep all its controls on that message. */
function attachedText(body: Body, originals: APIEmbed[]): Body {
    const full = [body.content, ...originals.map(plainText)].filter(Boolean).join("\n\n");
    const files = [...(body.files ?? [])];
    const names = new Set(files.map((file) => (file as { name?: string }).name));
    let name = "full-text.md";
    for (let index = 2; names.has(name); index++) name = `full-text-${index}.md`;
    files.push(new AttachmentBuilder(Buffer.from(full, "utf8"), { name }));
    return {
        ...body,
        files,
        content: shorten(full, 1850, "…") + `\n\nFull text attached in **${name}**.`,
        embeds: [],
        allowedMentions: quiet,
    };
}

/**
 * Preflight all parts before sending the first one. Never duplicate files or actionable controls, relax a
 * mention restriction, or change the target of a button. Archive chunks, moves and draft identities are exact.
 */
export async function outbound(
    input: Input,
    delivery: Delivery,
    fileLimit = DEFAULT_UPLOAD_BYTES,
    editing = false
): Promise<OutboundMessage[]> {
    const source = input instanceof MessagePayload ? input.options : input;
    const body: Body = typeof source === "string" ? { content: source } : source;
    const flags = messageFlags(body.flags);
    const v2 = !!(flags & MessageFlags.IsComponentsV2);
    checkMentions(body.allowedMentions);
    checkThread(body.threadName, body.appliedTags);
    if (body.username !== undefined) checkText(body.username, 80, "The webhook name");
    requireLimit((body.stickers?.length ?? 0) <= 3, "Choose at most three stickers.");
    requireLimit(
        !v2 || !(body.content || body.embeds?.length || body.stickers?.length || body.poll),
        "This layout can’t mix message text or embeds with display components."
    );
    checkComponents(body.components ?? [], v2 ? "v2" : "legacy");
    const originals = body.embeds?.map(readEmbed) ?? [];
    const groups = embedGroups(originals);
    const pieces = splitText(body.content ?? "", MAX_CONTENT).filter((text) => text.trim().length > 0);
    requireLimit(
        editing ||
            pieces.length ||
            groups.length ||
            body.files?.length ||
            body.components?.length ||
            body.stickers?.length ||
            body.poll,
        "This message would be empty. Add some text or a file and try again."
    );
    const length = Math.max(groups.length, pieces.length, 1);
    const prepare = async (message: Body) => prepareFiles(message, fileLimit);
    if (length === 1) {
        const normalized = groups[0] ?? [];
        let next = isDeepStrictEqual(originals, normalized) ? body : { ...body, embeds: normalized };
        // Discarded whitespace-only chunks must never put an oversized original back on the wire.
        if (body.content && body.content.length > MAX_CONTENT) {
            requireLimit(delivery !== "exact", "This post needs a shorter message.");
            next = { ...next, content: pieces[0] ?? "" };
        }
        const result = await prepare(next);
        // A pre-built MessagePayload can contain an already resolved body. Only its checked options are sent.
        if (result === body) return [source];
        return [result];
    }
    requireLimit(delivery !== "exact", "This post needs more than one message. Split the text or attachments and try again.");
    if (
        delivery === "single" ||
        (body.files?.length && groups.length > 1 && JSON.stringify(originals).includes("attachment://"))
    ) {
        return [await prepare(attachedText(body, originals))];
    }
    const parts: OutboundMessage[] = [];
    for (let i = 0; i < length; i++) {
        const last = i === length - 1;
        const embeds = groups[i - (length - groups.length)];
        const next: Body = last ? { ...body } : { flags: body.flags, ephemeral: body.ephemeral, allowedMentions: quiet };
        if (pieces[i]) next.content = pieces[i];
        else delete next.content;
        if (embeds) next.embeds = embeds;
        else delete next.embeds;
        parts.push(await prepare(next));
    }
    return parts;
}

export async function singleMessage(input: Input, exact = false, fileLimit?: number, editing = false): Promise<OutboundMessage> {
    return (await outbound(input, exact ? "exact" : "single", fileLimit, editing))[0];
}

export async function editMessage<T>(
    message: { edit(options: MessageEditOptions | string): Promise<T> },
    options: MessageEditOptions | string,
    exact = false
): Promise<T> {
    return message.edit((await singleMessage(options, exact, undefined, true)) as MessageEditOptions | string);
}

export function editExactMessage<T>(
    message: { edit(options: MessageEditOptions | string): Promise<T> },
    options: MessageEditOptions | string
) {
    return editMessage(message, options, true);
}

export async function checkedEdit(options: MessageEditOptions): Promise<MessageEditOptions> {
    return (await singleMessage(options, true, undefined, true)) as MessageEditOptions;
}
