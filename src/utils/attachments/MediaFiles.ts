import fs from "node:fs/promises";
import type { BaseAttachment } from "../../submissions/Attachment.js";
import { getFileKey } from "./FileNames.js";
import { copyManagedFile } from "../AtomicFile.js";
import { managedDirectory, mediaPath, safeJoinPath } from "../SafePath.js";

/** Only prune a submission's dedicated media folder once the new selection
 * has succeeded. Published entries and shared comment folders are separate. */
export async function pruneMedia(folder: string, files: readonly BaseAttachment[]): Promise<void> {
    const keep = new Set(files.flatMap(file => file.path ? [file.path.toLowerCase()] : []));
    await managedDirectory(folder, false);
    for (const entry of await fs.readdir(folder, { withFileTypes: true })) {
        if (entry.isFile() && !entry.name.startsWith(".") && !keep.has(entry.name.toLowerCase())) {
            await fs.unlink(safeJoinPath(folder, entry.name));
        }
    }
}

/** Copy first. The caller can retire the original only after the new path is durable. */
export async function stageRename(folder: string, original: BaseAttachment, file: BaseAttachment, images: boolean) {
    const ext = images ? "png" : "";
    const source = original.path || getFileKey(original, ext);
    const target = getFileKey(file, ext);
    if (source === target) return;
    const oldPath = mediaPath(folder, source);
    const newPath = mediaPath(folder, target);
    await copyManagedFile(oldPath, newPath);
    file.path = target;
    // On a case-insensitive volume both spellings may refer to the same file.
    if (source.toLowerCase() !== target.toLowerCase()) return (saved: boolean) => fs.unlink(saved ? oldPath : newPath);
}
