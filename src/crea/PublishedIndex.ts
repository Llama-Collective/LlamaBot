import fs from "node:fs/promises";
import { z } from "zod";
import type { ArchiveEntry } from "../archive/ArchiveEntry.js";
import { safeJoinPath } from "../utils/SafePath.js";
import { CREA_FOLDER, CREA_INDEX_FILE } from "./CreaPublish.js";

const INDEX = z.object({
    format: z.literal("crea-index/1"),
    archive: z.object({ id: z.string() }),
    submission: z.object({ id: z.string() }),
    exported: z.number(),
    timelines: z.array(z.object({
        branch: z.number().int(), name: z.string().nullable(), published: z.boolean(),
        preview: z.record(z.string(), z.number()).nullable(),
    })),
    conversations: z.array(z.object({ title: z.string().nullable(), hidden: z.unknown() })).optional(),
});

/** Read the published copy of this entry only. Excluded timelines and hidden conversations stay out of agent context. */
export async function publishedIndex(archive: string, entry: ArchiveEntry) {
    const file = safeJoinPath(entry.getFolderPath(), CREA_FOLDER, CREA_INDEX_FILE);
    const stat = await fs.stat(file).catch(() => null);
    if (!stat?.isFile() || stat.size > 16 * 1024 * 1024) return null;
    const json = await fs.readFile(file, "utf-8").then(text => JSON.parse(text)).catch(() => null);
    const result = INDEX.safeParse(json);
    if (!result.success || result.data.archive.id !== archive || result.data.submission.id !== entry.getData().id) return null;
    const { exported, timelines, conversations } = result.data;
    return {
        exported,
        timelines: timelines.filter(row => row.published).map(({ branch, name, preview }) => ({ branch, name, preview })),
        conversations: (conversations ?? []).flatMap(item => item.hidden === null && item.title ? [item.title] : []),
    };
}
