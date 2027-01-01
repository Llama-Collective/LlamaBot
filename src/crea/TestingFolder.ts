import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import { promisify } from "node:util";
import { holdTemporary, managedDirectory, managedFile, safeJoinPath } from "../utils/SafePath.js";

/** Crea owns everything inside this leaf. Attachments and images remain separate. */
export const TESTING_FOLDER = "crea-testing";

export async function prepareTestingFolder(folder: string, serviceUser = process.env.CREA_STORAGE_USER ?? (process.platform === "linux" ? "creaserver" : "")) {
    await managedDirectory(folder, false);
    if (!await managedFile(safeJoinPath(folder, "submission.json"))) throw new Error("Missing submission");
    const destination = safeJoinPath(folder, TESTING_FOLDER);
    const existing = await fs.lstat(destination).catch(error => {
        if (error.code !== "ENOENT") throw error;
        return null;
    });
    if (existing) {
        if (!existing.isDirectory()) throw new Error("Unsafe testing directory");
        return destination;
    }
    // Grant access to a fresh private leaf only. No shell and no arguments from Discord.
    const temporary = await fs.mkdtemp(safeJoinPath(folder, ".prepare-crea-"));
    const release = holdTemporary(temporary);
    try {
        if (serviceUser) {
            if (!/^[a-z_][a-z0-9_-]{0,31}$/.test(serviceUser)) throw new Error("Invalid service account");
            await promisify(execFile)("/usr/bin/setfacl", ["-m", `u:${serviceUser}:rwx`, "--", temporary], { timeout: 1200 });
        }
        await fs.rename(temporary, destination).catch(error => {
            if (error.code !== "ENOTEMPTY" && error.code !== "EEXIST") throw error;
        });
        return await managedDirectory(destination, false);
    } finally {
        release();
        await fs.rmdir(temporary).catch(error => { if (error.code !== "ENOENT") throw error; });
    }
}

/** Removing an unfinished thread ends its draft. The test record and every
 * tester’s saved branch outlive the thread, including on single-user hosts. */
export async function removeDraftFiles(folder: string): Promise<void> {
    await managedDirectory(folder, false);
    if (!await managedFile(safeJoinPath(folder, "submission.json"))) return;
    for (const item of await fs.readdir(folder)) {
        if (item === TESTING_FOLDER) continue;
        await fs.rm(safeJoinPath(folder, item), { force: true, recursive: true });
    }
    await fs.rmdir(folder).catch(error => { if (error.code !== "ENOTEMPTY" && error.code !== "ENOENT") throw error; });
}
