import { createGunzip } from 'node:zlib';
import { ArchiveLimit, type ArchiveBudget } from './ArchiveBudget.js';

const fields = new Set([
    'Data.Version.Name', 'Data.LevelName', 'MinecraftDataVersion',
    'Metadata.EnclosingSize.x', 'Metadata.EnclosingSize.y', 'Metadata.EnclosingSize.z',
    ...['', 'Schematic.'].flatMap(prefix => ['DataVersion', 'Width', 'Height', 'Length', 'size.0', 'size.1', 'size.2'].map(key => prefix + key)),
]);
const parents = new Set(['', 'Data', 'Data.Version', 'Metadata', 'Metadata.EnclosingSize', 'Schematic']);
const widths = [0, 1, 2, 4, 8, 4, 8];

/** Read only the Java NBT scalars used in a checklist. Skipped arrays cost their
 * encoded size, never one JS object or iteration per block. */
function readFields(bytes: Buffer) {
    let cursor = 0, remaining = 1_000_000;
    const result = new Map<string, string | number>();
    const take = (n: number) => {
        const start = cursor;
        if (n < 0 || (cursor += n) > bytes.length) throw new Error('Invalid NBT length');
        return start;
    };
    const byte = () => bytes[take(1)];
    const length = () => {
        const value = bytes.readInt32BE(take(4));
        if (value < 0) throw new Error('Invalid NBT count');
        return value;
    };
    const string = (keep: boolean) => {
        const size = bytes.readUInt16BE(take(2));
        const start = take(size);
        return keep && size <= 512 ? bytes.toString('utf8', start, cursor) : '';
    };
    function visit(type: number, key: string | null, depth: number): void {
        if (--remaining < 0 || depth > 64) throw new ArchiveLimit('NBT exceeds structure limit');
        const keep = key !== null && fields.has(key);
        if (widths[type]) {
            const start = take(widths[type]);
            if (keep && type <= 3) result.set(key, bytes.readIntBE(start, widths[type]));
        } else if (type === 8) {
            const value = string(keep);
            if (keep) result.set(key, value);
        } else if (type === 10) {
            for (let child = byte(); child !== 0; child = byte()) {
                const name = string(key !== null && parents.has(key));
                visit(child, !name || name.includes('.') ? null : key ? key + '.' + name : name, depth + 1);
            }
        } else if (type === 7 || type === 11 || type === 12 || type === 9) {
            const child = type === 9 ? byte() : type === 7 ? 1 : type === 11 ? 3 : 4;
            const size = length();
            if (!size) return;
            if (child < 1 || child > 12) throw new Error('Invalid NBT list type');
            if (widths[child] && !((key === 'size' || key === 'Schematic.size') && size === 3)) {
                take(widths[child] * size);
            } else {
                if (size > remaining) throw new ArchiveLimit('NBT list exceeds limit');
                for (let index = 0; index < size; index++) {
                    visit(child, size === 3 && key ? key + '.' + index : null, depth + 1);
                }
            }
        } else throw new Error('Unknown NBT tag');
    }

    if (byte() !== 10) throw new Error('Expected an NBT compound');
    string(false);
    visit(10, '', 0);
    if (cursor !== bytes.length) throw new Error('Unexpected trailing NBT data');
    return result;
}

/** A level.dat has its own gzip layer inside the ZIP. No format auto-detection
 * or second decompressor after this one. Failed reads also spend their bytes. */
export async function parseNbtWithLimit(data: Buffer, maxBytes: number, budget?: ArchiveBudget) {
    if (!Number.isSafeInteger(maxBytes) || maxBytes < 1 || data.length > maxBytes) throw new ArchiveLimit('NBT exceeds size limit');
    if (data[0] !== 0x1f || data[1] !== 0x8b) return readFields(data);
    const maximum = Math.min(maxBytes, 4 * 1024 * 1024 + data.length * 200);
    const decoder = createGunzip();
    const chunks: Buffer[] = [];
    let total = 0;
    try {
        decoder.end(data);
        for await (const chunk of decoder) {
            total += chunk.length;
            budget?.expanded(chunk.length, true);
            if (total > maximum) throw new ArchiveLimit('NBT exceeds decompressed size limit');
            chunks.push(chunk);
        }
        return readFields(Buffer.concat(chunks, total));
    } finally {
        decoder.destroy();
    }
}
