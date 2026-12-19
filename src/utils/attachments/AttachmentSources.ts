import type { Message, Snowflake, TextBasedChannel, TextThreadChannel } from 'discord.js'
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

export function getAttachmentsFromText(text: string, attachments: BaseAttachment[], timestamp: number, author: Author): BaseAttachment[] {
    // Find all URLs in the message
    const urls = text.match(/https?:\/\/(www\.)?[-a-zA-Z0-9@:%._\+~#=]{1,256}\.[a-zA-Z0-9()]{1,6}\b([-a-zA-Z0-9()@:%_\+.~#?&//=]*)/g)
    if (urls) {
        urls.forEach(urlCandidate => {
            const url = urlCandidate.endsWith(')') ? urlCandidate.slice(0, -1) : urlCandidate; // remove trailing parenthesis if exists
            // check first match location, if it is preceded by a colon + space, it has a description
            const index = text.indexOf(url);
            let description;
            if (index > 2 && text.charAt(index - 1) === ' ' && text.charAt(index - 2) === ':') {
                // then get whole line before that
                const lineStart = text.lastIndexOf('\n', index - 2) + 1;
                description = text.substring(lineStart, index - 2).trim();

                // make sure description doesn't start with a dash, or star (used for lists)
                if (description.startsWith('- ') || description.startsWith('* ')) {
                    description = description.substring(2).trim();
                }
            }

            // if description is too long, truncate it
            if (description && description.length > 300) {
                description = truncateStringWithEllipsis(description, 300);
            }

            // Check if mediafire
            // https://www.mediafire.com/file/idjbw9lc1kt4obj/1_17_Crafter-r2.zip/file
            // https://www.mediafire.com/folder/5ajiire4a6cs5/Scorpio+MIS
            if (url.startsWith('https://www.mediafire.com/file/') || url.startsWith('https://www.mediafire.com/folder/')) {
                const id = url.split('/')[4].substring(0, 20) // limit to first 20 characters
                const name = url.split('/')[5]
                // check if duplicate
                if (attachments.some(attachment => attachment.id === id)) {
                    return;
                }
                attachments.push({
                    id: id,
                    name: name,
                    contentType: 'mediafire',
                    url: url,
                    timestamp: timestamp,
                    author: author,
                    source: AttachmentSource.URLInMessage,
                    description: description || '',
                    canDownload: false // MediaFire links cannot be downloaded directly
                })
            } else if (url.startsWith('https://youtu.be/') || url.startsWith('https://www.youtube.com/watch')) {
                // YouTube links
                let videoId = (new URL(url).searchParams.get('v') || url.split('/').pop() || '').substring(0, 20);
                if (!videoId) return;

                // clean video id
                videoId = videoId.replace(/[^a-zA-Z0-9_-]/g, '');

                if (attachments.some(attachment => attachment.id === videoId)) {
                    return;
                }

                const urlCleaned = new URL(url); // remove trailing parenthesis if exists

                // remove the si parameter if exists for anti-tracking
                urlCleaned.searchParams.delete('si');

                attachments.push({
                    id: videoId,
                    name: `YouTube Video ${videoId}`,
                    contentType: 'youtube',
                    url: urlCleaned.toString(),
                    timestamp: timestamp,
                    author: author,
                    source: AttachmentSource.URLInMessage,
                    description: description || '',
                    canDownload: false // YouTube links cannot be downloaded directly
                })
            } else if (DISCORD_ATTACHMENT_REGEX.test(url)) {
                // https://cdn.discordapp.com/attachments/749137321710059542/912059917106548746/Unbreakable_8gt_reset_6gt_box_replacement.litematic?ex=6832c4bd&is=6831733d&hm=1e5ff51ca94199d70f26ad2611715c86afbb095e3da120416e55352ccf43f7a4&
                const id = url.split('/')[5]
                const name = url.split('/')[6].split('?')[0]
                if (attachments.some(attachment => attachment.id === id)) {
                    return;
                }
                attachments.push({
                    id: id,
                    name: name,
                    contentType: 'discord',
                    url: url,
                    timestamp: timestamp,
                    author: author,
                    source: AttachmentSource.URLInMessage,
                    description: description || '',
                    canDownload: true // Discord CDN links can be downloaded directly
                })
            } else if (url.startsWith('https://bilibili.com/') || url.startsWith('https://www.bilibili.com/')) {
                // Bilibili links
                const urlObj = new URL(url);
                const videoId = (urlObj.pathname.split('/')[2] || urlObj.searchParams.get('bvid') || '').substring(0, 20);
                if (!videoId) return;
                if (attachments.some(attachment => attachment.id === videoId)) {
                    return;
                }
                attachments.push({
                    id: videoId,
                    name: `Bilibili Video ${videoId}`,
                    contentType: 'bilibili',
                    url: url,
                    timestamp: timestamp,
                    author: author,
                    source: AttachmentSource.URLInMessage,
                    description: description || '',
                    canDownload: false // Bilibili links cannot be downloaded directly
                })
            }
        })
    }
    return attachments;
}

export function getAttachmentsFromMessage(message: Message, attachments: BaseAttachment[] = []): BaseAttachment[] {

    const author = getMessageAuthor(message);

    if (message.content.length > 0) {
        // Get attachments from the message text
        getAttachmentsFromText(message.content, attachments, message.createdTimestamp, author);
    }
    if (message.attachments.size > 0) {
        const hasDescription = message.content.startsWith("Description:");
        let description = hasDescription ? message.content.substring(12).trim() : '';

        if (!description && message.content.length < 100 && message.attachments.size === 1) {
            // If only one attachment, use whole message as description
            description = message.content.split('\n')[0].trim(); // only first line
        }

        // if description is too long, truncate it
        if (description && description.length > 300) {
            description = truncateStringWithEllipsis(description, 300);
        }

        message.attachments.forEach(attachment => {
            const index = attachments.findIndex(attachment2 => attachment2.id === attachment.id);

            if (index !== -1) {
                return;
            }
            attachments.push({
                id: attachment.id,
                name: attachment.name,
                contentType: attachment.contentType || 'unknown',
                url: attachment.url,
                timestamp: message.createdTimestamp,
                author: author,
                source: AttachmentSource.MessageAttachment,
                description: attachment.description || description || '',
                size: attachment.size,
                canDownload: true, // Discord attachments can be downloaded directly
            });
        })
    }

    if (message.messageSnapshots.size > 0) {
        message.messageSnapshots.forEach(snapshot => {
            if (snapshot.content.length > 0) {
                // Get attachments from the message snapshot text
                getAttachmentsFromText(snapshot.content, attachments, message.createdTimestamp, author);
            }
            if (snapshot.attachments.size > 0) {
                snapshot.attachments.forEach(attachment => {
                    const index = attachments.findIndex(attachment2 => attachment2.id === attachment.id);

                    if (index !== -1) {
                        return;
                    }
                    attachments.push({
                        id: attachment.id,
                        name: attachment.name,
                        contentType: attachment.contentType || 'unknown',
                        url: attachment.url,
                        timestamp: message.createdTimestamp,
                        author: author,
                        source: AttachmentSource.MessageAttachment,
                        description: attachment.description || '',
                        size: attachment.size,
                        canDownload: true, // Discord attachments can be downloaded directly
                    });
                })
            }
        })
    }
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
                    if (uploader && file.source === AttachmentSource.MessageAttachment) attachments.push({ ...file, author: uploader });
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
