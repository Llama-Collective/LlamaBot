import { crc32, deflateRawSync, gzipSync } from "node:zlib";
import nbt from "prismarine-nbt";

/** Tiny, deterministic ZIP files with a standard central directory. No external zip executable in tests. */
export function zipFixture(files: Readonly<Record<string, Buffer | string>>, stored = false): Buffer {
    const local: Buffer[] = [], central: Buffer[] = [];
    let offset = 0;
    for (const [name, data] of Object.entries(files)) {
        const bytes = Buffer.from(data), filename = Buffer.from(name);
        const body = stored ? bytes : deflateRawSync(bytes);
        const header = Buffer.alloc(30);
        header.writeUInt32LE(0x04034b50);
        header.writeUInt16LE(20, 4);
        header.writeUInt16LE(0x800, 6);
        header.writeUInt16LE(stored ? 0 : 8, 8);
        header.writeUInt32LE(crc32(bytes), 14);
        header.writeUInt32LE(body.length, 18);
        header.writeUInt32LE(bytes.length, 22);
        header.writeUInt16LE(filename.length, 26);
        const entry = Buffer.alloc(46);
        entry.writeUInt32LE(0x02014b50);
        entry.writeUInt16LE(20, 4);
        header.copy(entry, 6, 4, 30);
        entry.writeUInt32LE(offset, 42);
        local.push(header, filename, body);
        central.push(entry, filename);
        offset += header.length + filename.length + body.length;
    }
    const index = Buffer.concat(central);
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50);
    end.writeUInt16LE(central.length / 2, 8);
    end.writeUInt16LE(central.length / 2, 10);
    end.writeUInt32LE(index.length, 12);
    end.writeUInt32LE(offset, 16);
    return Buffer.concat([...local, index, end]);
}

export function worldLevel(version: string): Buffer {
    return gzipSync(nbt.writeUncompressed({
        name: "", type: "compound", value: {
            Data: { type: "compound", value: {
                LevelName: { type: "string", value: "Test world" },
                Version: { type: "compound", value: { Name: { type: "string", value: version } } },
            } },
        },
    }));
}

/** Mirrors Crea's metadata layout. World and script payloads are opaque to the bot. */
export function sessionFiles(prefix = "", shape = 2): Record<string, string> {
    const json = JSON.stringify;
    const files = {
        "session.json": json({ appVersion: "0.0.2", shape, durable: { frontier: [[4, 2024], [12, 73]] },
            tracks: { open: [{ cursor: { branch: 4, at: { tick: 100 } } }] } }),
        "world/initial.bin": "opaque",
        "world/seed.bin": "opaque",
        "timelines/manifest.json": json({ branches: [12, 4], mainId: 4 }),
        "timelines/4/manifest.json": json({ id: 4 }), "timelines/4/inputs.json": "[]",
        "timelines/12/manifest.json": json({ id: 12 }), "timelines/12/inputs.json": "[]",
        "scripts/shared-sources/logic.ts": "throw new Error('never execute')",
        "assistant/conversations/0.json": "private, intentionally not JSON",
        "schematics/sorter.litematic": "opaque",
        "tests/manifest.json": json({ version: 53, fixtures: [{}], batches: [
            { state: "completed", counts: [["passed", "10"], ["script-failed", "1"]], results: { size: "11" } },
            { state: "incomplete", counts: [["assertion-failed", "2"], ["cancelled", "1"], ["incomplete", "1"],
                ["execution-error", "1"], ["invalid-configuration", "1"]], results: { size: "6" } },
        ] }),
        "manifest.json": json({ format: "crea-session", version: 15, members: [
            { role: 0, name: "session", schemaVersion: 66, paths: ["session.json", "world/initial.bin", "world/seed.bin"] },
            { role: 1, name: "tree", schemaVersion: 66, paths: ["timelines/manifest.json"] },
            { role: 8, name: "tests", schemaVersion: 66, paths: [], roots: ["tests/"] },
        ] }),
    };
    return Object.fromEntries(Object.entries(files).map(([name, data]) => [prefix + name, data]));
}
