import fs from 'fs/promises';
import path from 'path';

/** The write in flight for each file, so writes to one path never overlap (across every writer in the process). */
const queues = new Map<string, Promise<void>>();
let sequence = 0;

/**
 * Writes `data` to `filePath` so that a reader (this bot, Crea, the website build) sees either the old file or the
 * new one, never a partial one: the bytes go to a temporary file in the same directory, are flushed to disk, and
 * the temporary file is renamed over the target. Writes to the same path run one after another, in call order.
 * The directory is created if missing. Rejects if the write fails; the old file is then left as it was.
 */
export function writeFileAtomic(filePath: string, data: string | Uint8Array): Promise<void> {
    const target = path.resolve(filePath);
    const previous = queues.get(target) ?? Promise.resolve();
    const write = previous.catch(() => {}).then(() => replace(target, data));
    const settled = write.catch(() => {});
    queues.set(target, settled);
    void settled.then(() => { if (queues.get(target) === settled) queues.delete(target); });
    return write;
}

async function replace(target: string, data: string | Uint8Array): Promise<void> {
    const dir = path.dirname(target);
    await fs.mkdir(dir, { recursive: true });
    const temporary = path.join(dir, `.${path.basename(target)}.tmp-${process.pid}-${++sequence}`);
    // Keep the replaced file's permissions (other services read some of these files); new files get the default.
    const mode = await fs.stat(target).then(stat => stat.mode & 0o777, () => null);
    const handle = await fs.open(temporary, 'w');
    try {
        await handle.writeFile(data);
        if (mode !== null) await handle.chmod(mode);
        await handle.sync();
    } catch (error) {
        await handle.close().catch(() => {});
        await fs.rm(temporary, { force: true });
        throw error;
    }
    await handle.close();
    try {
        await fs.rename(temporary, target);
    } catch (error) {
        await fs.rm(temporary, { force: true });
        throw error;
    }
}
