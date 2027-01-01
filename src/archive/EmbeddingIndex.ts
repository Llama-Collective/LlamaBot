import fs from "fs/promises";
import { EmbeddingsEntry, EmbeddingsSearchResult, base64ToInt8Array, generateDocumentEmbeddings, loadHNSWIndex, makeHNSWIndex } from "../llm/EmbeddingUtils.js";
import { TemporaryCache } from "./TemporaryCache.js";
import { writeFileAtomic } from "../utils/AtomicFile.js";

/** Turns document texts into base64 embeddings, one per text, in order (the Python server's /embed). */
export type Embedder = (texts: string[]) => Promise<{ embeddings: string[] }>;

/** A nearest-neighbour index over vectors numbered by their position in the embeddings file. */
export interface VectorIndex {
    searchKnn(query: number[], numNeighbors: number): { neighbors: number[], distances: number[] };
}

/** Writes and reads a vector index file. */
export interface VectorIndexStore {
    /** Builds an index over `vectors` (point i is vectors[i]) and replaces the file at `path` with it atomically. */
    write(vectors: Int8Array[], path: string): Promise<unknown>;
    read(path: string): Promise<VectorIndex>;
}

/** The HNSW index the bot keeps on disk (hnsw.idx). */
export const hnswIndexStore: VectorIndexStore = {
    write: makeHNSWIndex,
    read: loadHNSWIndex,
};

/** Called with each path a save writes, in order, so a repository can stage it. */
export type StagePath = (path: string) => Promise<unknown> | void;

export type EmbeddingIndexOptions = {
    /** The embeddings file: a JSON array of EmbeddingsEntry, written with two-space indentation. */
    embeddingsPath: string;
    /** The vector index file; point i is the i-th entry of the embeddings file. */
    indexPath: string;
    /**
     * The facts layout: a JSON array of the identifiers in index order is kept at this path, search names results
     * from it, and an empty set of embeddings removes the index file instead of writing an empty index.
     */
    lookupPath?: string;
    embedder?: Embedder;
    store?: VectorIndexStore;
};

/** A document wanted in the index: refreshed when it has no embedding or one made at another updatedAt. */
export type WantedDocument<S> = {
    identifier: string;
    updatedAt: number;
    /** What `prepare` needs to produce the text; documents with the same source are embedded once. */
    source: S;
};

export type PreparedDocument = {
    identifier: string;
    updatedAt: number;
    text: string;
};

export type RefreshOptions<S> = {
    /** Documents embedded per request. */
    chunkSize: number;
    /** Loads the texts for one chunk of sources; a source it leaves out keeps whatever embedding it had. */
    prepare: (sources: S[]) => Promise<PreparedDocument[]> | PreparedDocument[];
    /** A chunk whose embedding request failed is skipped; this is told why. */
    onEmbedError: (error: unknown) => void;
    stage?: StagePath;
};

const INDEX_CACHE_MS = 5 * 60 * 1000;

/**
 * One embeddings file and the vector index built from it, as the archive, the dictionary and the fact base keep them.
 * The index is loaded lazily and cached for five minutes; every save drops the cached copy.
 */
export class EmbeddingIndex {
    private readonly embeddingsPath: string;
    private readonly indexPath: string;
    private readonly lookupPath?: string;
    private readonly embedder: Embedder;
    private readonly store: VectorIndexStore;
    private readonly indexCache: TemporaryCache<VectorIndex | null>;

    constructor(options: EmbeddingIndexOptions) {
        this.embeddingsPath = options.embeddingsPath;
        this.indexPath = options.indexPath;
        this.lookupPath = options.lookupPath;
        this.embedder = options.embedder ?? generateDocumentEmbeddings;
        this.store = options.store ?? hnswIndexStore;
        this.indexCache = new TemporaryCache<VectorIndex | null>(INDEX_CACHE_MS, async () => {
            return await this.store.read(this.indexPath).catch(() => null);
        });
    }

    getEmbeddingsPath(): string {
        return this.embeddingsPath;
    }

    getIndexPath(): string {
        return this.indexPath;
    }

    /** The stored embeddings, or none if the file is missing or unreadable. */
    async load(): Promise<EmbeddingsEntry[]> {
        return fs.readFile(this.embeddingsPath, 'utf-8')
            .then(data => JSON.parse(data) as EmbeddingsEntry[])
            .catch(() => []);
    }

    /** Embeds texts with this index's embedder. */
    embed(texts: string[]): Promise<{ embeddings: string[] }> {
        return this.embedder(texts);
    }

    /** Replaces the embeddings file only; the index is left as it is. */
    async writeEntries(entries: EmbeddingsEntry[]): Promise<void> {
        await writeFileAtomic(this.embeddingsPath, JSON.stringify(entries, null, 2));
    }

    /** Replaces the embeddings file, the lookup file (facts layout) and the index, staging the embeddings and index. */
    async save(entries: EmbeddingsEntry[], stage?: StagePath): Promise<void> {
        await this.writeEntries(entries);
        await stage?.(this.embeddingsPath);
        if (this.lookupPath !== undefined) {
            await writeFileAtomic(this.lookupPath, JSON.stringify(entries.map(entry => entry.identifier), null, 2));
            if (entries.length === 0) {
                await fs.unlink(this.indexPath).catch(() => null);
                this.indexCache.clear();
                return;
            }
        }
        await this.store.write(entries.map(entry => base64ToInt8Array(entry.embedding)), this.indexPath);
        this.indexCache.clear();
        await stage?.(this.indexPath);
    }

    /** Empties the embeddings (and lookup) files and removes the index, ignoring failures. */
    async reset(): Promise<void> {
        await writeFileAtomic(this.embeddingsPath, JSON.stringify([], null, 2)).catch(() => null);
        if (this.lookupPath !== undefined) {
            await writeFileAtomic(this.lookupPath, JSON.stringify([], null, 2)).catch(() => null);
        }
        await fs.unlink(this.indexPath).catch(() => null);
        this.indexCache.clear();
    }

    /**
     * Brings the stored embeddings in line with `wanted`: embeddings of identifiers not wanted are dropped, wanted
     * documents without an embedding or with one made at another updatedAt are embedded again, `chunkSize` at a time.
     * Kept embeddings keep their place and new ones are appended. Saves (and stages) only if something was refreshed
     * or dropped, and returns whether it saved.
     */
    async refresh<S>(wanted: Iterable<WantedDocument<S>>, options: RefreshOptions<S>): Promise<boolean> {
        const stored = await this.load();
        const byIdentifier = new Map<string, EmbeddingsEntry>(stored.map(entry => [entry.identifier, entry]));
        const seen = new Set<string>();
        const toRefresh = new Set<S>();
        for (const document of wanted) {
            seen.add(document.identifier);
            const existing = byIdentifier.get(document.identifier);
            if (!existing || existing.updated_at !== document.updatedAt) {
                toRefresh.add(document.source);
            }
        }

        const toDrop = stored.filter(entry => !seen.has(entry.identifier)).map(entry => entry.identifier);
        for (const identifier of toDrop) {
            byIdentifier.delete(identifier);
        }

        const sources = Array.from(toRefresh);
        for (let i = 0; i < sources.length; i += options.chunkSize) {
            const documents = await options.prepare(sources.slice(i, i + options.chunkSize));
            const result = await this.embedder(documents.map(document => document.text)).catch((e: unknown) => {
                options.onEmbedError(e);
                return null;
            });
            if (result === null) {
                continue;
            }
            for (let j = 0; j < documents.length; j++) {
                const document = documents[j];
                byIdentifier.set(document.identifier, {
                    identifier: document.identifier,
                    updated_at: document.updatedAt,
                    embedding: result.embeddings[j]
                });
            }
        }

        if (toRefresh.size === 0 && toDrop.length === 0) {
            return false;
        }
        await this.save(Array.from(byIdentifier.values()), options.stage);
        return true;
    }

    /** The stored documents nearest to `embedding`, nearest first. None if there is no index or nothing in it. */
    async search(embedding: Int8Array, numNeighbors: number): Promise<EmbeddingsSearchResult[]> {
        const [index, identifiers] = await Promise.all([this.indexCache.get(), this.loadIdentifiers()]);
        if (!index || identifiers.length === 0) {
            return [];
        }
        const found = index.searchKnn(Array.from(embedding), numNeighbors);
        const results: EmbeddingsSearchResult[] = [];
        for (let i = 0; i < found.neighbors.length; i++) {
            const neighbor = found.neighbors[i];
            if (neighbor < 0 || neighbor >= identifiers.length) {
                continue;
            }
            results.push({ identifier: identifiers[neighbor], distance: found.distances[i] });
        }
        // ascending distance
        results.sort((a, b) => a.distance - b.distance);
        return results;
    }

    /** Drops the cached index; the next search reads the file again. */
    invalidate(): void {
        this.indexCache.clear();
    }

    /** The identifier of each index point, in point order. */
    private async loadIdentifiers(): Promise<string[]> {
        if (this.lookupPath === undefined) {
            return (await this.load()).map(entry => entry.identifier);
        }
        return fs.readFile(this.lookupPath, 'utf-8')
            .then(data => JSON.parse(data) as string[])
            .catch(() => []);
    }
}
