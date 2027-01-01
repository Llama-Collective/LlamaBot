import { Attachment } from "../submissions/Attachment.js";
import { postToMarkdown, StyleInfo } from "../utils/MarkdownUtils.js";
import { transformOutputWithReferencesForGithub } from "../utils/ReferenceUtils.js";
import { escapeDiscordString, escapeString, getAuthorName } from "../utils/Util.js";
import { ArchiveComment } from "./ArchiveComments.js";
import { ArchiveEntryData } from "./ArchiveEntry.js";
import { imageLinks } from "./ImageLinks.js";
import { isAttachmentImage } from "../utils/attachments/AttachmentKinds.js";
import { relationLines } from "../health/EntryHealth.js";
import { sessionDescription, sessionFileText } from "../crea/SessionAttachment.js";

function altAttribute(text: string): string {
    return text.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

function formatAttachment(attachment: Attachment): string {
    const firstLine = (() => {
        if (attachment.creaSessions?.length) {
            const file = `[${escapeDiscordString(attachment.name)}](${encodeURI(attachment.path || '')})`;
            const details = attachment.creaSessions.length > 1 ? attachment.creaSessions.map((session, index) =>
                `\n  - Session ${index + 1} · ${sessionDescription(session)}`).join("") : "";
            return `- ${file} · ${sessionFileText(attachment)}${details}`;
        } else if (attachment.litematic) {
            return `- [${attachment.name}](${encodeURI(attachment.path || '')}): ` + (attachment.litematic.error || `MC ${attachment.litematic.version}, Size ${attachment.litematic.size} blocks`);
        } else if (attachment.wdl) {
            return `- [${attachment.name}](${encodeURI(attachment.path || '')}): ${attachment.wdl.error || `MC ${attachment.wdl.version}`}`;
        } else if (attachment.contentType === 'mediafire') {
            return `- [${attachment.name}](${attachment.url}): Mediafire link`;
        } else if (attachment.youtube) {
            return `- [${escapeDiscordString(attachment.youtube.title)}](${attachment.url}): by [${escapeDiscordString(attachment.youtube.author_name)}](${attachment.youtube.author_url})`;
        } else if (attachment.contentType === 'youtube') {
            return `- ${attachment.url}: YouTube video`;
        } else if (attachment.contentType === 'bilibili') {
            return `- [${attachment.name}](${attachment.url}): Bilibili video`;
        }

        if (attachment.canDownload && attachment.path) {
            return `- [${attachment.name}](${encodeURI(attachment.path || '')}): ${attachment.contentType}`;
        }

        return `- [${attachment.name}](${attachment.url}): ${attachment.contentType}`;
    })();

    // check if it has description
    if (attachment.description && attachment.description.trim().length > 0) {
        return `${firstLine}\n  - ${attachment.description.trim()}`;
    } else {
        return firstLine;
    }

}

export function makeEntryReadMe(
    entryData: ArchiveEntryData,
    comments: ArchiveComment[],
    schemaStyles: Record<string, StyleInfo>
): string {
    let text = [];
    text.push(`# ${entryData.name}\n`);

    if (entryData.images.length > 0) {
        const image = entryData.images[0];
        text.push(`<img alt="${image.alt ? altAttribute(image.alt) : escapeString(image.name)}" src="${encodeURI(image.path || '')}?raw=1"${(image.height || 200) > 300 ? " height=\"300px\"" : ""}>\n\n`)
    }
    if (entryData.authors.length > 0) {
        text.push(`**Authors:** *${entryData.authors.filter(a => !a.dontDisplay).map(o => getAuthorName(o)).join(", ")}*\n\n`);
    }
    if (entryData.endorsers.length > 0) {
        text.push(`**Endorsed by:** *${entryData.endorsers.map(o => getAuthorName(o)).join(", ")}*\n\n`);
    }
    text.push(`**Tags:** *${entryData.tags.map(o => o.name).join(", ")}*\n\n`);
    if (entryData.post) {
        text.push(`**Original post:** [View on Discord](${entryData.post.threadURL})\n\n`);
    }

    const post = postToMarkdown(entryData.records, entryData.styles || {}, schemaStyles);
    const transformed = transformOutputWithReferencesForGithub(post, entryData.references);
    text.push(`${imageLinks(transformed, entryData.images, "images")}\n`);
    for (const line of relationLines(entryData)) text.push(`\n${line}\n`);


    const authorsWithReasons = entryData.authors.filter(author => author.reason);
    if (authorsWithReasons.length > 0) {
        text.push(`\n## Acknowledgements:\n`);
        for (const author of authorsWithReasons) {
            text.push(`- ${getAuthorName(author)}: ${transformOutputWithReferencesForGithub(author.reason || '', entryData.author_references)}\n`);
        }
    }

    if (entryData.images.length > 1) {
        text.push(`\n## Other Images\n`);
        text.push(entryData.images.slice(1).map(image => {
            const alt = image.alt ? ` alt="${altAttribute(image.alt)}"` : "";
            return `<img${alt} src="${encodeURI(image.path || '')}?raw=1"${(image.height || 200) > 300 ? " height=\"300px\"" : ""}>`;
        }).join('\n\n') + '\n');
    }

    if (entryData.attachments.length > 0) {
        text.push(`\n## Resources\n`);
        text.push(entryData.attachments.map(attachment => {
            return formatAttachment(attachment);
        }).join('\n') + '\n');
    }

    if (comments.length > 0) {
        text.push(`\n## Comments\n`);
        comments.forEach(comment => {
            text.push(`\n### ${getAuthorName(comment.sender)} (${new Date(comment.timestamp).toLocaleDateString()})\n`);
            text.push(`${imageLinks(comment.content, comment.attachments.filter(isAttachmentImage), "comments_attachments")}\n`);

            const imageAttachments = comment.attachments.filter(attachment => attachment.contentType.startsWith('image/'));
            if (imageAttachments.length > 0) {
                text.push(imageAttachments.map(attachment => `<img alt="${escapeString(attachment.name)}" src="${encodeURI(attachment.path || '')}?raw=1" height="150px">`).join('\n\n') + '\n');
            }

            if (comment.attachments.length > imageAttachments.length) {
                text.push(`\n**Other attachments:**\n`);
                text.push(comment.attachments.filter(attachment => !attachment.contentType.startsWith('image/') && attachment.canDownload).map(attachment => {
                    return formatAttachment(attachment);
                }).join('\n') + '\n');
            }
            text.push(`\n`);
        });
    }

    return text.join('');
}
