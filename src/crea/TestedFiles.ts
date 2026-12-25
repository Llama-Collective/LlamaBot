import { escapeMarkdown } from "discord.js";
import type { BaseAttachment } from "../submissions/Attachment.js";
import { truncateFileName } from "../utils/StringUtils.js";

/** Signed Crea replies only. The record page, embeds and AI tools see names,
 * never the storage identifiers or digests. */
export type TestedFile = {
    readonly id: string;
    readonly hash: string;
    readonly name: string;
    readonly changed?: boolean;
};
type Attachment = Pick<BaseAttachment, "id" | "hash" | "name">;
const HASH = /^[a-f0-9]{64}$/;
const nameOK = (name: unknown): name is string => typeof name === "string" && !!name.trim() && name.length <= 200 &&
    !/[\p{Cc}\u202a-\u202e\u2066-\u2069<>/\\]|@(?:everyone|here)|\|\||#grant=|www\./iu.test(name);

export function testedFiles(input: unknown): readonly TestedFile[] | undefined {
    if (!Array.isArray(input) || !input.length) return;
    const files = new Map<string, TestedFile>();
    for (const row of input.slice(0, 1024)) {
        if (!row || typeof row !== "object") continue;
        const { id, hash, name, changed } = row;
        if (typeof id !== "string" || !id || id.length > 200 || typeof hash !== "string" || !HASH.test(hash) ||
            !nameOK(name) || (changed !== undefined && typeof changed !== "boolean")) continue;
        files.set(hash, { id, hash, name, ...(changed !== undefined && { changed }) });
    }
    if (!files.size) return;
    return [...files.values()].sort((a, b) => Number(!!b.changed) - Number(!!a.changed)).slice(0, 64);
}

/** Compare even a cached record with the selection being rendered. An immutable
 * upload id is a fallback for legacy attachments which have no content hash. */
export function compareTestFiles(files: readonly TestedFile[] | undefined, selected?: readonly Attachment[] | null) {
    if (!files?.length || selected === undefined) return files;
    const current = selected ?? [];
    return files.map(file => {
        const match = current.find(item => item.hash?.toLowerCase() === file.hash) ??
            current.find(item => item.id === file.id && !HASH.test(item.hash?.toLowerCase() ?? ""));
        return { ...file, name: nameOK(match?.name) ? match.name : file.name, changed: !match };
    });
}

/** Prioritize the files a reviewer needs to recheck. Leave enough space for
 * a complete evidence link even when the submission has many long names. */
export function testFileDetail(files: readonly TestedFile[] | undefined) {
    if (!files?.length) return;
    const changed = files.filter(file => file.changed);
    const outdated = changed.length > 0;
    const shown = outdated ? changed : files;
    const names = shown.slice(0, 3).map(file => escapeMarkdown(truncateFileName(file.name, 80)));
    if (shown.length > 3) names.push(`+${shown.length - 3} more`);
    return { outdated, label: outdated ? "Changed or removed" : "Files used", text: names.join(" · ") };
}
