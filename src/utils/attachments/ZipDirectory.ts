import path from "node:path";
import type { Entry, ZipFile } from "yauzl";
import { readCreaSession, type CreaSessionMetadata, type ReadZipJson } from "../../crea/SessionAttachment.js";

/** One budget across an upload and all its nested ZIPs. A session can have tens of thousands of tiny test files.
 * Keep their names only. In particular a Crea session can put its index last. */
export function metadataBudget() {
    return { entries: 100_000, nameBytes: 16 * 1024 * 1024, jsonBytes: 32 * 1024 * 1024, packages: 32 };
}
export type MetadataBudget = ReturnType<typeof metadataBudget>;

export type Directory = {
    names: Set<string>;
    documents: Map<string, Entry>;
    payloads: Map<string, Entry>;
};

/** Retain handles to possible metadata, level.dat and nested archives. All reads are done in memory. */
export async function readDirectory(zip: ZipFile, budget: MetadataBudget): Promise<Directory> {
    const names = new Set<string>();
    const documents = new Map<string, Entry>();
    const payloads = new Map<string, Entry>();
    if (zip.entryCount > budget.entries) throw new Error("ZIP contains too many entries");
    await new Promise<void>((resolve, reject) => {
        zip.once("error", reject);
        zip.once("end", resolve);
        zip.on("entry", (entry: Entry) => {
            try {
                const original = entry.fileName.replaceAll("\\", "/");
                budget.nameBytes -= Buffer.byteLength(original);
                if (--budget.entries < 0 || budget.nameBytes < 0 || original.length > 4096) throw new Error("ZIP directory exceeds the metadata budget");
                if (original.split("/").includes("..") || path.posix.isAbsolute(original) || original.includes("\0")) throw new Error("Invalid ZIP member path");
                if (((entry.externalFileAttributes >>> 16) & 0o170000) === 0o120000) throw new Error("Symlinks are not allowed in ZIPs");
                const name = path.posix.normalize(original);
                if (!name.endsWith("/") && name !== "__MACOSX" && !name.startsWith("__MACOSX/")) {
                    if (names.has(name)) throw new Error("Duplicate ZIP member path");
                    names.add(name);
                    if (/(?:^|\/)(?:manifest|session)\.json$/.test(name)) documents.set(name, entry);
                    if (/(?:^|\/)level\.dat$|\.zip$/i.test(name)) payloads.set(name, entry);
                }
                zip.readEntry();
            } catch (error) { reject(error); }
        });
        zip.readEntry();
    });
    return { names, documents, payloads };
}

/** Like Crea's import picker, recognize a session at the root or in a folder, including multiple saves. */
export async function sessionsInDirectory(directory: Directory, parent: string, budget: MetadataBudget, read: ReadZipJson) {
    const sessions: CreaSessionMetadata[] = [];
    const prefixes: string[] = [];
    const candidates = [...directory.documents.keys()].filter(name => /(?:^|\/)session\.json$/.test(name))
        .map(name => name.slice(0, -"session.json".length)).sort((a, b) => a.length - b.length || a.localeCompare(b));
    for (const prefix of candidates) {
        if (prefixes.some(outer => prefix.startsWith(outer))) continue;
        if (!directory.names.has(prefix + "manifest.json") || !directory.names.has(prefix + "timelines/manifest.json")) continue;
        if (--budget.packages < 0) throw new Error("Too many Crea sessions in a ZIP");
        const relative = [parent, prefix.slice(0, -1)].filter(Boolean).join("/") || ".";
        const metadata = await readCreaSession(relative, prefix, directory.names, read);
        if (!metadata) continue;
        sessions.push(metadata);
        prefixes.push(prefix);
    }
    return { sessions, prefixes };
}
