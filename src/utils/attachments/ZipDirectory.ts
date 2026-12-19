import { ArchiveBudget, checkedEntries } from "./ArchiveBudget.js";
import type { Entry, ZipFile } from "yauzl";
import { readCreaSession, type CreaSessionMetadata, type ReadZipJson } from "../../crea/SessionAttachment.js";

export type Directory = {
    names: Set<string>;
    documents: Map<string, Entry>;
    payloads: Map<string, Entry>;
};

/** Retain handles to possible metadata, level.dat and nested archives. All reads are done in memory. */
export async function readDirectory(zip: ZipFile, budget: ArchiveBudget, depth: number): Promise<Directory> {
    const names = new Set<string>();
    const documents = new Map<string, Entry>();
    const payloads = new Map<string, Entry>();
    for await (const { name, entry } of checkedEntries(zip, budget, depth)) {
        names.add(name);
        if (/(?:^|\/)(?:manifest|session)\.json$/.test(name)) documents.set(name, entry);
        if (/(?:^|\/)level\.dat$|\.zip$/i.test(name)) payloads.set(name, entry);
    }
    return { names, documents, payloads };
}

/** Like Crea's import picker, recognize a session at the root or in a folder, including multiple saves. */
export async function sessionsInDirectory(directory: Directory, parent: string, budget: ArchiveBudget, read: ReadZipJson) {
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
