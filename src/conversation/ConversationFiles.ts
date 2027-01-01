import { currentJob, jobSignal } from "../staff/Jobs.js";
import fs from "node:fs/promises";
import path from "node:path";
import { AttachmentBuilder } from "discord.js";
import type { GuildHolder } from "../GuildHolder.js";
import type { ConversationSource } from "../submissions/SubmissionState.js";
import { DISCORD_ATTACHMENT_REGEX } from "../utils/attachments/AttachmentKinds.js";
import { downloadToFile } from "../utils/attachments/Download.js";
import { checkedUploadName } from "../utils/attachments/AttachmentAnalysis.js";
import { uniqueFileName } from "../utils/attachments/FileNames.js";
import { privateDirectory, removePrivateDirectory, safeJoinPath } from "../utils/SafePath.js";
import type { SourceMessage } from "./ConversationRules.js";

type Upload = ConversationSource["uploads"][number] & { url: string; size: number };
const MAX_BYTES = 9 * 1024 * 1024;
const DEVICE = /\.(?:litematic|schem|schematic|nbt|zip|mcstructure)$/i;
const MEDIA = /\.(?:png|jpe?g|gif|webp|mp4|mov|webm)$/i;

/** Only Discord uploads belonging to the selected messages, never arbitrary URLs from chat. Prefer the latest builds. */
export function sourceUploads(rows: readonly SourceMessage[], channelId: string) {
    const eligible: Upload[] = [];
    let count = 0;
    for (const row of [...rows].reverse()) {
        for (const file of row.files) {
            count++;
            if (file.spoiler || !DISCORD_ATTACHMENT_REGEX.test(file.url) || file.size <= 0 || !Number.isSafeInteger(file.size)) continue;
            const url = URL.parse(file.url);
            if (!url || !url.pathname.startsWith(`/attachments/${row.channelId ?? channelId}/${file.id}/`)) continue;
            const name = path.basename(file.name).replace(/[^a-z0-9_.-]/gi, "_").replace(/^\.+/, "").slice(-120);
            if ((!DEVICE.test(name) && !MEDIA.test(name)) || /^SPOILER_/i.test(name)) continue;
            eligible.push({ name, by: row.authorId, messageId: row.id, url: file.url, size: file.size });
        }
    }
    let bytes = 0;
    const picked: Upload[] = [];
    for (const upload of eligible.sort((a, b) => Number(DEVICE.test(b.name)) - Number(DEVICE.test(a.name)))) {
        if (bytes + upload.size > MAX_BYTES || picked.length >= 10) continue;
        const name = uniqueFileName(upload.name, new Set(picked.map(file => file.name.toLowerCase())), 2);
        picked.push({ ...upload, name });
        bytes += upload.size;
    }
    return { picked, count };
}

/** Keep the entire outbound message bounded. A missing/oversized file stays accessible via the linked originals. */
export async function copyConversationFiles(holder: GuildHolder, rows: readonly SourceMessage[], channelId: string) {
    const { picked, count } = sourceUploads(rows, channelId);
    const files: AttachmentBuilder[] = [];
    const uploads: ConversationSource["uploads"] = [];
    if (!picked.length) return { files, uploads, omitted: count };
    const temp = await privateDirectory(holder.getGuildFolder(), "conversation-");
    try {
        const signal = jobSignal(holder, 30_000);
        for (const [index, item] of picked.entries()) {
            currentJob(holder)?.checkpoint();
            if (signal.aborted) break;
            const destination = safeJoinPath(temp, String(index));
            try {
                await downloadToFile(item.url, destination, item.size, { followRedirect: false, retry: { limit: 0 }, signal, timeout: { request: 10_000 } });
                const bytes = await fs.readFile(destination);
                if (bytes.length !== item.size) continue;
                const checked = await checkedUploadName(item.name, destination);
                const name = uniqueFileName(checked, new Set(uploads.map(file => file.name.toLowerCase())), 2);
                files.push(new AttachmentBuilder(bytes, { name }));
                uploads.push({ name, by: item.by, messageId: item.messageId });
            } catch {
                currentJob(holder)?.checkpoint();
                // A failed download never blocks a text draft and its signed URL never goes into a log.
            }
        }
    } finally {
        await removePrivateDirectory(temp);
    }
    return { files, uploads, omitted: count - files.length };
}
