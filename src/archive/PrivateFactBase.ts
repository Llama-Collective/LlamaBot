import fs from "fs/promises";
import { EmbeddingsEntry, EmbeddingsSearchResult } from "../llm/EmbeddingUtils.js";
import { Snowflake } from "discord.js";
import { safeJoinPath, safeWorkspacePath } from "../utils/SafePath.js";
import { writeFileAtomic } from "../utils/AtomicFile.js";
import { EmbeddingIndex, type EmbeddingIndexOptions } from "./EmbeddingIndex.js";

export type QAFactSheet = {
    question: string;
    answer: string;
    category: string;
    citations: Array<Snowflake>;
}


export class PrivateFactBase {
    private isEnabled: boolean = false;
    private index: EmbeddingIndex;

    /** Settles once the folder has been read and its embeddings brought up to date. */
    readonly ready: Promise<void>;

    /** `index` replaces the embedder and vector store (tests); by default the Python server and hnswlib. */
    constructor(private folderPath: string, index: Pick<EmbeddingIndexOptions, 'embedder' | 'store'> = {}) {
        this.folderPath = safeWorkspacePath(folderPath);
        this.index = new EmbeddingIndex({
            embeddingsPath: safeJoinPath(this.folderPath, 'embeddings.json'),
            indexPath: safeJoinPath(this.folderPath, 'hnsw.idx'),
            lookupPath: safeJoinPath(this.folderPath, 'embeddings_lookup.json'),
            embedder: index.embedder,
            store: index.store,
        });

        this.ready = this.init();
    }

    /** Drops the cached vector index and its timer. */
    dispose(): void {
        this.index.invalidate();
    }

    private async getJSONFileList(): Promise<string[]> {
        try {
            const files = await fs.readdir(this.folderPath);
            return files.filter(file => file.endsWith('.json'));
        } catch (e) {
            return [];
        }
    }

    private async getFactsCategories(): Promise<string[]> {
        const jsonFiles = await this.getJSONFileList();
        // every file except embeddings.json and embeddings_lookup.json is a fact category
        const categories = jsonFiles.filter(file => file !== 'embeddings.json' && file !== 'embeddings_lookup.json')
            .map(file => file.replace('.json', ''));
        return categories;
    }

    private async init() {

        // first, check if JSON files exist in the folder
        const factCategories = await this.getFactsCategories();
        if (factCategories.length === 0) {
            this.isEnabled = false;
            return;
        }


        await this.buildEmbeddingsIndex();
        this.isEnabled = true;
    }

    async buildEmbeddingsIndex(): Promise<void> {
        const factCategories = await this.getFactsCategories();
        const factsForEmbedding: Array<{ identifier: string; text: string; }> = [];

        for (const category of factCategories) {
            const categoryPath = safeJoinPath(this.folderPath, `${category}.json`);
            const fileContents = await fs.readFile(categoryPath, 'utf-8').catch(() => null);
            if (!fileContents) {
                continue;
            }

            let facts: QAFactSheet[] = [];
            try {
                facts = JSON.parse(fileContents) as QAFactSheet[];
            } catch (e) {
                continue;
            }

            for (let i = 0; i < facts.length; i++) {
                const fact = facts[i];
                const identifier = `${category}::${i}`;
                const text = `Q: ${fact.question}\nA: ${fact.answer}`;
                factsForEmbedding.push({ identifier, text });
            }
        }

        if (factsForEmbedding.length === 0) {
            await this.index.reset();
            return;
        }

        const existingEmbeddings = await this.index.load();
        const embeddingsMap = new Map<string, EmbeddingsEntry>(existingEmbeddings.map(entry => [entry.identifier, entry]));
        const validIdentifiers = new Set(factsForEmbedding.map(fact => fact.identifier));

        for (const identifier of Array.from(embeddingsMap.keys())) {
            if (!validIdentifiers.has(identifier)) {
                embeddingsMap.delete(identifier);
            }
        }

        const missingFacts = factsForEmbedding.filter(fact => !embeddingsMap.has(fact.identifier));
        const chunkSize = 1000;
        for (let i = 0; i < missingFacts.length; i += chunkSize) {
            const chunk = missingFacts.slice(i, i + chunkSize);
            const embeddingResult = await this.index.embed(chunk.map(item => item.text)).catch(() => null);
            if (!embeddingResult || embeddingResult.embeddings.length === 0) {
                continue;
            }

            for (let j = 0; j < chunk.length && j < embeddingResult.embeddings.length; j++) {
                const chunkItem = chunk[j];
                embeddingsMap.set(chunkItem.identifier, {
                    identifier: chunkItem.identifier,
                    embedding: embeddingResult.embeddings[j],
                    updated_at: Date.now(),
                });
            }
        }

        const orderedEmbeddings: EmbeddingsEntry[] = [];
        for (const fact of factsForEmbedding) {
            const entry = embeddingsMap.get(fact.identifier);
            if (entry) {
                orderedEmbeddings.push(entry);
            }
        }

        // Writes embeddings.json, embeddings_lookup.json and the index (or removes it when nothing is embedded).
        await this.index.save(orderedEmbeddings);
    }

    async getClosest(embedding: Int8Array, numNeighbors: number): Promise<EmbeddingsSearchResult[]> {
        if (!this.isEnabled) {
            return [];
        }

        return this.index.search(embedding, numNeighbors);
    }

    async getFact(identifier: string): Promise<QAFactSheet | null> {
        if (!this.isEnabled) {
            return null;
        }
        const [category, factId] = identifier.split('::');
        if (!category || !factId) {
            return null;
        }

        const path = safeJoinPath(this.folderPath, `${category}.json`);

        const data = await fs.readFile(path, 'utf-8').then(content => JSON.parse(content) as QAFactSheet[]).catch(() => null);
        if (!data) {
            return null;
        }
        const fact = data[parseInt(factId)];
        return fact || null;
    }


    async updateFact(identifier: string, entry: QAFactSheet): Promise<void> {
        if (!this.isEnabled) {
            return;
        }
        const [category, factId] = identifier.split('::');
        if (!category || !factId) {
            return;
        }

        const path = safeJoinPath(this.folderPath, `${category}.json`);

        // read existing file
        const data = await fs.readFile(path, 'utf-8').then(content => JSON.parse(content) as QAFactSheet[]).catch(() => null);
        if (!data) {
            return;
        }
        const index = parseInt(factId);
        if (isNaN(index) || index < 0 || index >= data.length) {
            return;
        }
        data[index] = entry;

        // Write the whole category back: the file is the array of every fact in it.
        await writeFileAtomic(path, JSON.stringify(data, null, 2));

        // update embeddings
        const embeddings = await this.index.load();
        const embeddingEntry = embeddings.find(e => e.identifier === identifier);
        if (!embeddingEntry) {
            return;
        }

        // re-embed text
        const text = `Q: ${entry.question}\nA: ${entry.answer}`;
        const newEmbedding = await this.index.embed([text]).catch(() => null);
        if (!newEmbedding || newEmbedding.embeddings.length === 0) {
            return;
        }
        embeddingEntry.embedding = newEmbedding.embeddings[0];

        // save embeddings
        await this.index.writeEntries(embeddings);

        // rebuild index
        await this.buildEmbeddingsIndex();
    }

    isFactBaseEnabled(): boolean {
        return this.isEnabled;
    }


}
