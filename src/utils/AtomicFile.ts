import fs from 'fs/promises';
import path from 'path';
import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { holdTemporary, managedFile, safeWorkspacePath } from './SafePath.js';

/** The write in flight for each file, so writes to one path never overlap (across every writer in the process). */
const queues = new Map<string, Promise<void>>();

/**
 * Writes `data` to `filePath` so that a reader (this bot, Crea, the website build) sees either the old file or the
 * new one, never a partial one: the bytes go to a temporary file in the same directory, are flushed to disk, and
 * the temporary file is renamed over the target. Writes to the same path run one after another, in call order.
 * The directory is created if missing. Rejects if the write fails; the old file is then left as it was.
 */
export function writeFileAtomic(filePath: string, data: string | Uint8Array): Promise<void> {
    const target = safeWorkspacePath(filePath);
    const previous = queues.get(target) ?? Promise.resolve();
    const write = previous.catch(() => {}).then(() => replaceManagedFile(target, handle => handle.writeFile(data)));
    const settled = write.catch(() => {});
    queues.set(target, settled);
    void settled.then(() => { if (queues.get(target) === settled) queues.delete(target); });
    return write;
}

/** A random, exclusively created sibling is the only file opened for writing, including for streams. */
export async function replaceManagedFile(file: string, write: (handle: fs.FileHandle) => Promise<void>): Promise<void> {
    const target = safeWorkspacePath(file);
    const previous = await managedFile(target, true);
    const temporary = path.join(path.dirname(target), `.tmp-${randomUUID()}`);
    const handle = await fs.open(temporary, 'wx');
    const release = holdTemporary(temporary);
    try {
        try {
            await write(handle);
            if (previous) await handle.chmod(previous.mode & 0o777);
            await handle.sync();
        } finally {
            await handle.close();
        }
        await fs.rename(temporary, target);
    } catch (error) {
        await fs.rm(temporary, { force: true });
        throw error;
    } finally {
        release();
    }
}

export async function copyManagedFile(source: string, destination: string): Promise<void> {
    if (!await managedFile(source)) throw new Error('Missing attachment');
    const input = await fs.open(source, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
        await replaceManagedFile(destination, handle => handle.writeFile(input.createReadStream()));
    } finally {
        await input.close();
    }
}
