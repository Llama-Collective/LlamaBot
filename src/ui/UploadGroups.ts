import { DEFAULT_UPLOAD_BYTES, MAX_FILES, MAX_REQUEST_BYTES, requireLimit } from "./DiscordLimits.js";
import { splitIntoChunks } from "../utils/StringUtils.js";
import { discordAttachmentLink } from "../utils/attachments/AttachmentKinds.js";
import { MAX_CONTENT } from "../review/MessagePacking.js";

/** Leave space for multipart headers, text and escaped attachment descriptions. The outgoing
 * payload is measured again with its actual metadata before Discord receives anything. */
const batchBytes = MAX_REQUEST_BYTES - 128 * 1024;

/** Preserve source order and keep the items too large to re-upload available for link fallback. */
export function uploadGroups<T extends { size: number }>(uploads: readonly T[], maxFile = DEFAULT_UPLOAD_BYTES) {
    const groups: T[][] = [];
    const oversized: T[] = [];
    let bytes = 0;
    for (const file of uploads) {
        if (!Number.isSafeInteger(file.size) || file.size < 0 || file.size > maxFile || file.size > batchBytes) {
            oversized.push(file);
            continue;
        }
        if (!groups.length || groups.at(-1)!.length >= MAX_FILES || bytes + file.size > batchBytes) {
            groups.push([]);
            bytes = 0;
        }
        groups.at(-1)!.push(file);
        bytes += file.size;
    }
    return { groups, oversized };
}

/** Legacy channel imports are allowed continuations. A file larger than a bot can upload
 * keeps its original Discord link. The regular assistant import has its own explicit preview. */
export function importParts<T extends { size: number; url: string; spoiler?: boolean }>(content: string, uploads: readonly T[]) {
    const { groups, oversized } = uploadGroups(uploads);
    const links = oversized.map((file) => {
        const link = discordAttachmentLink(file.url);
        requireLimit(link && link.length <= MAX_CONTENT - 8, "An oversized upload needs a working Discord attachment link.");
        return file.spoiler ? `|| ${link} ||` : link;
    });
    const parts = splitIntoChunks([content, ...links].filter(Boolean).join("\n"), MAX_CONTENT);
    return Array.from({ length: Math.max(groups.length, parts.length, 1) }, (_, i) => ({
        content: parts[i] || (groups[i]?.length ? "" : "(no content)"),
        files: groups[i] ?? [],
    }));
}
