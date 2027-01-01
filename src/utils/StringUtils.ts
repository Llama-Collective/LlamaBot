import { safeEnd, splitText } from "../review/MessagePacking.js";
import type { Snowflake } from 'discord.js'
import Path from 'path'

/** Strings and Discord text: escaping, truncating, splitting into messages, reading channel topics. */

export function escapeString(str: string): string {
    if (!str) return '';
    return str
        .trim()
        .replace(/ +/g, '_')
        .replace(/[^a-zA-Z0-9_\-.]/g, '')
}

export function escapeDiscordString(str: string): string {
    if (!str) return '';
    return str
        .replace(/\\/g, '\\\\') // Escape backslashes
        .replace(/`/g, '\\`')   // Escape backticks
        .replace(/_/g, '\\_')   // Escape underscores
        .replace(/\*/g, '\\*')   // Escape asterisks
        .replace(/~/g, '\\~')   // Escape tildes
        .replace(/>/g, '\\>')   // Escape greater than
        .replace(/</g, '\\<')   // Escape less than
        .replace(/!/g, '\\!');  // Escape exclamation marks
}

export function truncateStringWithEllipsis(str: string, maxLength: number, ellipsis = '...'): string {

    if (str.length <= maxLength) {
        return str;
    }

    if (maxLength <= ellipsis.length) {
        return ellipsis.slice(0, maxLength);
    }

    const sliceLength = maxLength - ellipsis.length;
    const markdownLinkRegex = /\[([^\]]+)\]\(([^)]+)\)/g;

    let adjusted = str;
    let match: RegExpExecArray | null;

    while ((match = markdownLinkRegex.exec(adjusted)) !== null) {
        const start = match.index;
        const end = start + match[0].length;

        if (start < sliceLength && sliceLength < end) {
            // Remove the Markdown wrapper when the cut would land inside a link.
            adjusted = adjusted.slice(0, start) + match[1] + adjusted.slice(end);

            if (adjusted.length <= maxLength) {
                return adjusted;
            }

            markdownLinkRegex.lastIndex = start;
            continue;
        }

        if (start >= sliceLength) {
            break;
        }
    }

    return adjusted.slice(0, safeEnd(adjusted, sliceLength)) + ellipsis;
}

export function splitIntoChunks(text: string, max: number): string[] {
    return splitText(text,max).filter(part => part.trim().length > 0);
}

export function truncateFileName(fileName: string, maxLength: number): string {
    if (fileName.length <= maxLength) {
        return fileName;
    }
    const extension = fileName.toLowerCase().endsWith(".crea.zip") ? fileName.slice(-9) : Path.extname(fileName);
    const baseName = Path.basename(fileName, extension);
    const truncatedBaseName = baseName.slice(0, safeEnd(baseName, Math.max(0, maxLength - extension.length - 3)));
    let newName = `${truncatedBaseName}...${extension}`;
    if (newName.length > maxLength) {
        // If the truncated name is still too long, truncate further
        newName = newName.slice(0, safeEnd(newName, maxLength));
    }
    return newName;
}

export function extractUserIdsFromText(text: string): Snowflake[] {
    const userIds: Snowflake[] = [];
    const regex = /<@!?(\d{17,19})>/g; // Matches <@123456789012345678> or <@!123456789012345678>
    let match;
    while ((match = regex.exec(text)) !== null) {
        const userId = match[1]; // The first capturing group contains the user ID
        if (userId && !userIds.includes(userId)) {
            userIds.push(userId as Snowflake);
        }
    }
    return userIds;
}

export function formatSize(sizeInBytes: number): string {
    if (sizeInBytes < 1024) {
        return `${sizeInBytes} B`;
    } else if (sizeInBytes < 1024 * 1024) {
        return `${(sizeInBytes / 1024).toFixed(2)} KB`;
    } else if (sizeInBytes < 1024 * 1024 * 1024) {
        return `${(sizeInBytes / (1024 * 1024)).toFixed(2)} MB`;
    } else {
        return `${(sizeInBytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
    }
}

export function getCodeAndDescriptionFromTopic(topic: string): { code: string | null, description: string } {
    if (!topic) {
        return { code: null, description: '' };
    }
    // /Code: ([a-zA-Z]*)/
    // description is everything other than the code
    const codeMatch = topic.match(/(Code: ([a-zA-Z0-9_]*))/);
    let code = null;
    let description = topic;
    if (codeMatch) {
        code = codeMatch[2].toUpperCase();
        description = topic.replace(codeMatch[1], '').trim();
    }
    return { code, description };
}

export function splitCode(code: string): { channelCode: string, entryNumber: number } {
    // code is in the format "[a-zA-Z]*[0-9]+"
    const match = code.match(/^([a-zA-Z]+)(\d+)$/);
    if (!match) {
        return { channelCode: '', entryNumber: -1 }
    }
    const channelCode = match[1];
    const entryNumber = parseInt(match[2]);
    if (isNaN(entryNumber)) {
        return { channelCode: '', entryNumber: -1 }
    }

    return { channelCode, entryNumber };
}

/** Preserve complete index lines where possible and split any line too large for one message. */
export function chunkLines(lines: string[], max: number): string[] {
    return splitIntoChunks(lines.map(line => line + "\n").join(""),max);
}
