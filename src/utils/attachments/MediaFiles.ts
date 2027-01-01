import fs from "node:fs/promises";
import type { BaseAttachment } from "../../submissions/Attachment.js";
import { managedDirectory, safeJoinPath } from "../SafePath.js";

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
