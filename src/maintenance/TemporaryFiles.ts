import fs from "node:fs/promises";
import { managedDirectory, safeJoinPath, temporaryInUse } from "../utils/SafePath.js";

const HOUR = 3_600_000;
export const TEMPORARY_LIFETIME = 6 * HOUR;
const write = /^\.tmp-[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const scratch = (names: string) => new RegExp("^(?:" + names + ")-[a-zA-Z0-9]{6}$");
const jobs = scratch("review|optimize|compare|world");
const images = scratch("image");
const relay = scratch("relay");
const guildWork = scratch("conversation|zip-preview");
const post = scratch("post");
const debug = scratch("inspect");
const indexes = scratch("index");
const preparing = scratch("\\.prepare-crea");

/** Only known scratch names in their owning directory. Never follow a symlink or walk
 * the archive, an uploaded world, a user's saved session, or a submission's file tree. */
export async function evictTemporaryFiles(root: string, now = Date.now(), forDebug = false) {
    const cutoff = now - TEMPORARY_LIFETIME;
    let removed = 0;
    async function scan(folder: string, names?: RegExp, nested?: (child: string, name: string) => Promise<void>) {
        try {
            const base = await managedDirectory(folder, false);
            for (const item of await fs.readdir(base, { withFileTypes: true })) {
                if (item.isSymbolicLink()) continue;
                const path = safeJoinPath(base, item.name);
                const directory = item.isDirectory();
                const matched = directory ? names?.test(item.name) : item.isFile() && write.test(item.name);
                if (!matched) {
                    if (directory && nested) await nested(path, item.name);
                    continue;
                }
                if (temporaryInUse(path)) continue;
                const info = await fs.lstat(path).catch(() => null);
                if (!info || info.mtimeMs > cutoff || temporaryInUse(path) ||
                    (directory ? !info.isDirectory() : !info.isFile() || info.nlink !== 1)) continue;
                // A Crea provisioning directory may only be removed while empty.
                try {
                    if (directory && names === preparing) await fs.rmdir(path);
                    else if (directory) await fs.rm(path, { recursive: true, force: true });
                    else await fs.unlink(path);
                    removed++;
                } catch (error) {
                    const code = (error as NodeJS.ErrnoException).code;
                    if (code !== "ENOENT" && code !== "ENOTEMPTY") console.warn("A temporary file could not be removed.");
                }
            }
        } catch (error) {
            const code = (error as NodeJS.ErrnoException).code;
            if (code !== "ENOENT" && code !== "ENOTEMPTY") console.warn("Temporary file cleanup skipped an unavailable location.");
        }
    }

    if (forDebug) await scan(root, debug);
    else await scan(root, guildWork, async (folder, name) => {
        if (name === "discord-image-temp") return scan(folder, post);
        if (name === "facts") return scan(folder, indexes);
        if (name !== "submissions") return;
        await scan(folder, undefined, async (submission, id) => {
            if (!/^\d{17,20}$/.test(id)) return;
            await scan(submission, preparing, async (child, kind) => {
                if (kind === "temp") await scan(child, jobs);
                if (kind === "downloaded_images") await scan(child, images);
                if (kind === "attachments") await scan(child, relay);
                if (kind === "processed_images" || kind === "revisions") await scan(child);
            });
        });
    });
    return removed;
}

/** The existing bot loop calls this on startup and hourly. Run one scan at a time
 * in the background, so neither a large archive nor a slow disk blocks saving. */
let nextSweep = 0;
let running = false;
export function cleanTemporaryFilesIfDue(guildFolders: () => string[], now = Date.now()) {
    if (running || now < nextSweep) return;
    nextSweep = now + HOUR;
    running = true;
    void (async () => {
        const debugRoot = safeJoinPath(process.cwd(), "debug");
        const debugInfo = await fs.lstat(debugRoot).catch(() => null);
        let removed = debugInfo?.isDirectory() ? await evictTemporaryFiles(debugRoot, now, true) : 0;
        for (const folder of guildFolders()) removed += await evictTemporaryFiles(folder, now);
        if (removed) console.log("Removed abandoned LlamaBot temporary files or directories:", removed);
    })().catch(() => console.warn("Unable to complete temporary file cleanup.")).finally(() => { running = false; });
}
