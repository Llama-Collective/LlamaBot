import path from 'node:path';
import { crc32 } from 'node:zlib';
import type { Entry, ZipFile } from 'yauzl';

const MiB = 1024 * 1024;
const GROSS_LIMIT = 2048 * MiB;
const MAX_MEMBER = 512 * MiB;
const MAX_RATIO = 200;
const RATIO_ALLOWANCE = 4 * MiB;
export const MAX_WORLD_ENTRIES = 20_000;
export const MAX_LEVEL_DAT_BYTES = 16 * MiB;

export class ArchiveLimit extends Error {}
export type ExtractionBudget = { remainingBytes: number; perEntryLimit: number };

function cap(value: number | undefined, limit: number) {
    if (value === undefined) return limit;
    if (!Number.isSafeInteger(value) || value < 0) throw new ArchiveLimit("Invalid ZIP limit");
    return Math.min(value, limit);
}

/** One instance for an entire tree. Charge all declared entries (even ones skipped),
 * then independently count every byte actually produced, including inner gzip layers.
 * The caller may tighten the limits for interactive previews, never raise them. */
export class ArchiveBudget {
    entries: number;
    remainingBytes: number;
    readonly perEntryLimit: number;
    jsonBytes = 32 * MiB;
    packages = 32;
    worlds = 32;
    private directoryBytes = 24 * MiB;
    private directories: number;
    private archives = 64;
    private declaredBytes = GROSS_LIMIT;
    private compressedBytes = GROSS_LIMIT;
    private nbtBytes = 64 * MiB;
    private readonly deadline: number;

    constructor(disk: boolean, limits?: ExtractionBudget) {
        this.entries = disk ? MAX_WORLD_ENTRIES : 100_000;
        this.directories = this.entries;
        this.remainingBytes = cap(limits?.remainingBytes, disk ? GROSS_LIMIT : 128 * MiB);
        this.perEntryLimit = cap(limits?.perEntryLimit, disk ? MAX_MEMBER : 64 * MiB);
        this.deadline = Date.now() + (disk ? 120_000 : 30_000);
    }

    checkTime() {
        if (Date.now() > this.deadline) throw new ArchiveLimit('ZIP processing time limit exceeded');
    }

    start(zip: ZipFile, depth: number) {
        this.checkTime();
        if (depth > 4 || --this.archives < 0) throw new ArchiveLimit('Too many nested ZIP archives');
        if (!Number.isSafeInteger(zip.entryCount) || zip.entryCount < 0 || zip.entryCount > this.entries) {
            throw new ArchiveLimit('ZIP contains too many entries');
        }
        if (!Number.isSafeInteger(zip.fileSize) || zip.fileSize < 0 || zip.fileSize > 1024 * MiB) {
            throw new ArchiveLimit('ZIP input exceeds size limit');
        }
        // Independent of claimed compressed sizes and of how many children share the same bytes.
        if (!depth) this.declaredBytes = Math.min(this.declaredBytes, RATIO_ALLOWANCE + MAX_RATIO * zip.fileSize);
    }

    chargeDirectory() {
        if (--this.directories < 0) throw new ArchiveLimit('Too many ZIP directories');
    }

    charge(entry: Entry, size: number) {
        this.checkTime();
        this.directoryBytes -= size + entry.extraFieldLength + entry.fileCommentLength + 46;
        if (--this.entries < 0 || this.directoryBytes < 0) throw new ArchiveLimit('ZIP directory exceeds its limit');
        const { compressedSize: packed, uncompressedSize: unpacked } = entry;
        if (!Number.isSafeInteger(packed) || packed < 0 || !Number.isSafeInteger(unpacked) || unpacked < 0
            || unpacked > MAX_MEMBER || unpacked > RATIO_ALLOWANCE + MAX_RATIO * packed) {
            throw new ArchiveLimit('ZIP member exceeds size or expansion limit');
        }
        this.declaredBytes -= unpacked;
        this.compressedBytes -= packed;
        if (this.declaredBytes < 0 || this.compressedBytes < 0) throw new ArchiveLimit('ZIP tree exceeds its size limit');
    }

    world() {
        this.checkTime();
        if (--this.worlds < 0) throw new ArchiveLimit('Too many Minecraft worlds in a ZIP');
    }

    get levelLimit() {
        return Math.min(MAX_LEVEL_DAT_BYTES, this.nbtBytes, this.remainingBytes);
    }

    expanded(size: number, nbt = false) {
        this.checkTime();
        this.remainingBytes -= size;
        if (nbt) this.nbtBytes -= size;
        if (this.remainingBytes < 0 || this.nbtBytes < 0) throw new ArchiveLimit('Archive exceeds expanded byte limit');
    }
}

/** Validate every entry before using its name. Only ordinary files and directories
 * are accepted. Track implicit parents as well as explicit names and aliases. */
export async function* checkedEntries(zip: ZipFile, budget: ArchiveBudget, depth: number) {
    budget.start(zip, depth);
    const paths = new Map<string, 'dir' | 'implicit' | 'file'>();
    const headers = new Set<number>();
    for await (const entry of zip.eachEntry()) {
        const original = entry.fileName;
        const bytes = Buffer.byteLength(original);
        budget.charge(entry, Math.max(bytes, entry.fileNameLength));
        const isDir = original.endsWith('/');
        const kind = (entry.externalFileAttributes >>> 16) & 0o170000;
        if ((kind && kind !== (isDir ? 0o040000 : 0o100000)) || (isDir && entry.uncompressedSize)
            || entry.isEncrypted() || ![0, 8].includes(entry.compressionMethod)) throw new Error('Unsupported ZIP member type');
        if (!Number.isSafeInteger(entry.relativeOffsetOfLocalHeader) || entry.relativeOffsetOfLocalHeader < 0
            || entry.relativeOffsetOfLocalHeader + 30 + entry.compressedSize > zip.fileSize
            || headers.has(entry.relativeOffsetOfLocalHeader)) throw new Error('Invalid or duplicate ZIP member offset');
        headers.add(entry.relativeOffsetOfLocalHeader);
        if (!original || bytes > 1024 || /[\\:\p{Cc}]/u.test(original) || path.posix.isAbsolute(original)
            || original.split('/').includes('..')) throw new Error('Invalid ZIP member path');
        const name = path.posix.normalize(original).replace(/\/$/, '');
        if (name === '.' && isDir) continue;
        const parts = name.split('/');
        if (parts.length > 32 || parts.some(part => !part || part === '.' || part.endsWith('.') || part.endsWith(' ')
            || /^\.git$/i.test(part) || Buffer.byteLength(part) > 255)) throw new Error('Invalid ZIP member path');
        let key = '';
        for (const [i, part] of parts.entries()) {
            key += '/' + part.normalize('NFC').toLowerCase();
            const seen = paths.get(key);
            const leaf = i === parts.length - 1;
            if (seen === 'file' || (leaf && seen && !(isDir && seen === 'implicit'))) throw new Error('Duplicate ZIP member path');
            if (!seen && (!leaf || isDir)) budget.chargeDirectory();
            if (leaf) paths.set(key, isDir ? 'dir' : 'file');
            else if (!seen) paths.set(key, 'implicit');
        }
        if (!isDir && parts[0] !== '__MACOSX') yield { name, entry };
    }
}

/** Cap *before* yielding a chunk to a writer. A failed read still spends its bytes. */
export async function* memberBytes(zip: ZipFile, entry: Entry, budget: ArchiveBudget, limit = budget.perEntryLimit) {
    const maximum = Math.min(budget.remainingBytes, budget.perEntryLimit, limit);
    if (entry.uncompressedSize > maximum) throw new ArchiveLimit('ZIP member exceeds expanded byte limit');
    const stream = await zip.openReadStreamPromise(entry);
    let total = 0, checksum = 0;
    try {
        for await (const chunk of stream) {
            total += chunk.length;
            budget.expanded(chunk.length);
            if (total > maximum || total > entry.uncompressedSize) throw new ArchiveLimit('ZIP member exceeds its size limit');
            checksum = crc32(chunk, checksum);
            yield chunk as Buffer;
        }
        if (total !== entry.uncompressedSize || checksum !== entry.crc32) throw new Error('ZIP member failed integrity check');
    } finally {
        stream.destroy();
    }
}

export async function readMember(zip: ZipFile, entry: Entry, budget: ArchiveBudget, limit?: number) {
    const chunks: Buffer[] = [];
    for await (const chunk of memberBytes(zip, entry, budget, limit)) chunks.push(chunk);
    return Buffer.concat(chunks);
}
