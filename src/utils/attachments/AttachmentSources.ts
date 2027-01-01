import type { Attachment as DiscordAttachment, Message, Snowflake, TextBasedChannel, TextThreadChannel } from 'discord.js'
import { type Attachment, AttachmentSource, type BaseAttachment } from '../../submissions/Attachment.js'
import type { Author } from '../../submissions/Author.js'
import { getMessageAuthor } from '../AuthorUtils.js'
import { truncateStringWithEllipsis } from '../StringUtils.js'
import { DISCORD_ATTACHMENT_REGEX } from './AttachmentKinds.js'

/** Attachments found in messages: uploaded files, forwarded files, and links (Discord CDN, MediaFire, YouTube, Bilibili). */

export async function iterateAllMessages(channel: TextBasedChannel, iterator: (message: Message) => Promise<boolean>) {
    let messages = await channel.messages.fetch({ limit: 100 });
    while (messages.size > 0) {
        for (const msg of messages.values()) {
            // If the iterator returns false, stop iterating
            if (!await iterator(msg)) {
                return;
            }
        }
        messages = await channel.messages.fetch({ limit: 100, before: messages.last()?.id });
    }
}

type LinkedFile = Pick<BaseAttachment, "id" | "name" | "contentType" | "url" | "canDownload">;

/** A partial link in one message must not break the picker for the whole thread. */
function linkedFile(url: string): LinkedFile | undefined {
    if (!url.startsWith("https://") || !URL.canParse(url)) return;
    const parsed = new URL(url);
    const [, kind, key, label] = parsed.pathname.split("/");
    if (DISCORD_ATTACHMENT_REGEX.test(url)) {
        const match = /^\/attachments\/\d+\/(\d+)\/([^/]+)$/.exec(parsed.pathname);
        if (match) return { id: match[1], name: match[2], contentType: "discord", url, canDownload: true };
    } else if (parsed.host === "www.mediafire.com" && (kind === "file" || kind === "folder") && key) {
        const id = key.slice(0, 20);
        return { id, name: label || `MediaFire ${kind} ${id}`, contentType: "mediafire", url, canDownload: false };
    } else if (parsed.host === "youtu.be" || (parsed.host === "www.youtube.com" && kind === "watch")) {
        const id = parsed.host === "youtu.be" ? kind : parsed.searchParams.get("v");
        if (!id || !/^[a-zA-Z0-9_-]{1,20}$/.test(id)) return;
        parsed.searchParams.delete("si");
        return { id, name: `YouTube Video ${id}`, contentType: "youtube", url: parsed.toString(), canDownload: false };
    } else if (parsed.host === "bilibili.com" || parsed.host === "www.bilibili.com") {
        const id = (key || parsed.searchParams.get("bvid"))?.slice(0, 20);
        if (id) return { id, name: `Bilibili Video ${id}`, contentType: "bilibili", url, canDownload: false };
    }
}

export function getAttachmentsFromText(text: string, attachments: BaseAttachment[], timestamp: number, author: Author): BaseAttachment[] {
    const urls = text.matchAll(/https?:\/\/(www\.)?[-a-zA-Z0-9@:%._\+~#=]{1,256}\.[a-zA-Z0-9()]{1,6}\b([-a-zA-Z0-9()@:%_\+.~#?&//=]*)/g);
    for (const match of urls) {
        // A Markdown link at the end of a sentence can end in ")." in the match.
        // Keep punctuation out of the Discord filename and its download signature.
        const url = DISCORD_ATTACHMENT_REGEX.test(match[0]) ? match[0].replace(/[).:]+$/, "") : match[0].replace(/\)$/, "");
        const file = linkedFile(url);
        if (!file || attachments.some(attachment => attachment.id === file.id)) continue;
        let description = "";
        const index = match.index;
        if (index > 2 && text.slice(index - 2, index) === ": ") {
            const start = text.lastIndexOf("\n", index - 2) + 1;
            description = text.slice(start, index - 2).trim().replace(/^[-*] +/, "").trim();
        }
        attachments.push({
            ...file, timestamp, author, source: AttachmentSource.URLInMessage,
            description: truncateStringWithEllipsis(description, 300),
        });
    }
    return attachments;
}

/** Prefer the upload's metadata and uploader even if a newer message quoted its CDN link. */
function addUpload(attachments: BaseAttachment[], file: BaseAttachment): void {
    const index = attachments.findIndex(other => other.id === file.id);
    if (index < 0) attachments.push(file);
    else if (attachments[index].source === AttachmentSource.URLInMessage) attachments[index] = file;
}

export function getAttachmentsFromMessage(message: Message, attachments: BaseAttachment[] = []): BaseAttachment[] {
    const author = getMessageAuthor(message);
    const timestamp = message.createdTimestamp;
    const upload = (attachment: DiscordAttachment, description = "") => addUpload(attachments, {
        id: attachment.id, name: attachment.name, url: attachment.url, size: attachment.size,
        timestamp, author, source: AttachmentSource.MessageAttachment,
        description: attachment.description || description, contentType: attachment.contentType || "unknown", canDownload: true,
    });

    getAttachmentsFromText(message.content, attachments, timestamp, author);
    if (message.attachments.size) {
        let description = message.content.startsWith("Description:") ? message.content.substring(12).trim() : "";
        if (!description && message.content.length < 100 && message.attachments.size === 1) {
            description = message.content.split("\n")[0].trim();
        }
        message.attachments.forEach(file => upload(file, truncateStringWithEllipsis(description, 300)));
    }
    message.messageSnapshots.forEach(snapshot => {
        getAttachmentsFromText(snapshot.content, attachments, timestamp, author);
        snapshot.attachments.forEach(file => upload(file));
    });
    return attachments;
}

export async function getAllAttachments(channel: TextThreadChannel, selfID: Snowflake, starterAuthors?: ReadonlyMap<string, Author>): Promise<BaseAttachment[]> {
    let attachments: Attachment[] = [];

    await iterateAllMessages(channel, async (message: Message) => {
        if (message.author.id === selfID) {
            // A copied conversation's starter is the sole exception. Preserve the original uploader.
            if (message.id === channel.id && starterAuthors?.size) {
                for (const file of getAttachmentsFromMessage(message)) {
                    const uploader = starterAuthors.get(file.name);
                    if (uploader && file.source === AttachmentSource.MessageAttachment) addUpload(attachments, { ...file, author: uploader });
                }
            }
            return true;
        }
        // Get attachments from the message
        getAttachmentsFromMessage(message, attachments);

        return true;
    });
    return attachments;
}
