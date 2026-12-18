import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import '../testing/nativeStubs.js';
import type { EmbeddingsEntry } from '../llm/EmbeddingUtils.js';
import type { VectorIndex, VectorIndexStore } from './EmbeddingIndex.js';

const { EmbeddingIndex } = await import('./EmbeddingIndex.js');

/** The base64 embedding the stub embedder gives a vector. */
function encode(vector: number[]): string {
    return Buffer.from(Int8Array.from(vector).buffer).toString('base64');
}

/** An embedder answering from a table of text to vector, recording each request. */
function stubEmbedder(vectors: Record<string, number[]>) {
    const calls: string[][] = [];
    const embed = async (texts: string[]) => {
        calls.push(texts);
        return { embeddings: texts.map(text => encode(vectors[text] ?? [0, 0, 1])) };
    };
    return { embed, calls };
}

/** A failing embedder, as when the Python server is down. */
const failingEmbedder = async (): Promise<{ embeddings: string[] }> => { throw new Error('server down'); };

function cosineDistance(a: number[], b: number[]): number {
    let dot = 0, na = 0, nb = 0;
    for (let i = 0; i < a.length; i++) {
        dot += a[i] * b[i];
        na += a[i] * a[i];
        nb += b[i] * b[i];
    }
    return 1 - dot / (Math.sqrt(na) * Math.sqrt(nb));
}

/** A vector index kept as JSON (the real one is hnswlib's, a native addon), searched exhaustively. */
const jsonStore: VectorIndexStore = {
    async write(vectors, filePath) {
        await fs.writeFile(filePath, JSON.stringify(vectors.map(v => Array.from(v))));
    },
    async read(filePath): Promise<VectorIndex> {
        const points = JSON.parse(await fs.readFile(filePath, 'utf-8')) as number[][];
        return {
            searchKnn(query, numNeighbors) {
                const ranked = points.map((point, index) => ({ index, distance: cosineDistance(query, point) }))
                    .sort((a, b) => a.distance - b.distance)
                    .slice(0, numNeighbors);
                return { neighbors: ranked.map(r => r.index), distances: ranked.map(r => r.distance) };
            },
        };
    },
};

async function folder(t: TestContext): Promise<string> {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'llamabot-embeddings-'));
    t.after(() => fs.rm(dir, { recursive: true, force: true }));
    return dir;
}

function makeIndex(t: TestContext, dir: string, embed: (texts: string[]) => Promise<{ embeddings: string[] }>, lookup = false) {
    const index = new EmbeddingIndex({
        embeddingsPath: path.join(dir, 'embeddings.json'),
        indexPath: path.join(dir, 'hnsw.idx'),
        lookupPath: lookup ? path.join(dir, 'embeddings_lookup.json') : undefined,
        embedder: embed,
        store: jsonStore,
    });
    t.after(() => index.invalidate()); // the index cache holds a timer
    return index;
}

const texts: Record<string, string> = { A: 'text A', B: 'text B', C: 'text C' };
const prepare = (ids: string[]) => ids.map(id => ({ identifier: id, updatedAt: 10, text: texts[id] }));
const noError = () => assert.fail('no embedding request should fail');

test('existing embeddings files load unchanged, and search names the nearest first', async (t) => {
    const dir = await folder(t);
    const stored: EmbeddingsEntry[] = [
        { identifier: 'ABC001', updated_at: 5, embedding: encode([1, 0, 0]) },
        { identifier: 'ABC002', updated_at: 6, embedding: encode([0, 1, 0]) },
    ];
    await fs.writeFile(path.join(dir, 'embeddings.json'), JSON.stringify(stored, null, 2));
    await jsonStore.write(stored.map(e => new Int8Array(Buffer.from(e.embedding, 'base64'))), path.join(dir, 'hnsw.idx'));
    const { embed, calls } = stubEmbedder({});
    const index = makeIndex(t, dir, embed);

    assert.deepEqual(await index.load(), stored);
    const results = await index.search(Int8Array.from([0, 2, 1]), 2);
    assert.deepEqual(results.map(r => r.identifier), ['ABC002', 'ABC001']);
    assert.ok(results[0].distance <= results[1].distance);

    // Nothing changed: nothing is embedded or written.
    const before = await fs.readFile(path.join(dir, 'embeddings.json'), 'utf-8');
    const saved = await index.refresh([
        { identifier: 'ABC001', updatedAt: 5, source: 'ABC001' },
        { identifier: 'ABC002', updatedAt: 6, source: 'ABC002' },
    ], { chunkSize: 60, prepare, onEmbedError: noError });
    assert.equal(saved, false);
    assert.equal(calls.length, 0);
    assert.equal(await fs.readFile(path.join(dir, 'embeddings.json'), 'utf-8'), before);
});

test('search finds nothing without an index or embeddings', async (t) => {
    const dir = await folder(t);
    const index = makeIndex(t, dir, stubEmbedder({}).embed);
    assert.deepEqual(await index.search(Int8Array.from([1, 0, 0]), 3), []);
    assert.deepEqual(await index.load(), []);
});

test('refresh embeds new and changed documents in chunks, drops unwanted ones, and stages what it writes', async (t) => {
    const dir = await folder(t);
    const stored: EmbeddingsEntry[] = [
        { identifier: 'A', updated_at: 10, embedding: encode([1, 0, 0]) },
        { identifier: 'B', updated_at: 1, embedding: encode([0, 1, 0]) },
        { identifier: 'Z', updated_at: 1, embedding: encode([0, 0, 1]) },
    ];
    await fs.writeFile(path.join(dir, 'embeddings.json'), JSON.stringify(stored, null, 2));
    const { embed, calls } = stubEmbedder({ 'text B': [0, 3, 0], 'text C': [3, 3, 0] });
    const index = makeIndex(t, dir, embed);
    const staged: string[] = [];

    const saved = await index.refresh([
        { identifier: 'A', updatedAt: 10, source: 'A' }, // unchanged
        { identifier: 'B', updatedAt: 10, source: 'B' }, // changed
        { identifier: 'C', updatedAt: 10, source: 'C' }, // new
        { identifier: 'C', updatedAt: 10, source: 'C' }, // the same source is embedded once
    ], { chunkSize: 1, prepare, onEmbedError: noError, stage: (p) => { staged.push(p); } });

    assert.equal(saved, true);
    assert.deepEqual(calls, [['text B'], ['text C']]);
    const expected: EmbeddingsEntry[] = [
        stored[0],
        { identifier: 'B', updated_at: 10, embedding: encode([0, 3, 0]) },
        { identifier: 'C', updated_at: 10, embedding: encode([3, 3, 0]) },
    ];
    // Same format as before: kept entries keep their place, new ones are appended, two-space JSON.
    assert.equal(await fs.readFile(path.join(dir, 'embeddings.json'), 'utf-8'), JSON.stringify(expected, null, 2));
    assert.deepEqual(staged, [path.join(dir, 'embeddings.json'), path.join(dir, 'hnsw.idx')]);
    assert.deepEqual(JSON.parse(await fs.readFile(path.join(dir, 'hnsw.idx'), 'utf-8')), [[1, 0, 0], [0, 3, 0], [3, 3, 0]]);
    assert.equal((await index.search(Int8Array.from([1, 1, 0]), 1))[0].identifier, 'C');
});

test('a failed embedding request skips its chunk but still saves what was dropped', async (t) => {
    const dir = await folder(t);
    const stored: EmbeddingsEntry[] = [
        { identifier: 'A', updated_at: 10, embedding: encode([1, 0, 0]) },
        { identifier: 'Z', updated_at: 1, embedding: encode([0, 0, 1]) },
    ];
    await fs.writeFile(path.join(dir, 'embeddings.json'), JSON.stringify(stored, null, 2));
    const index = makeIndex(t, dir, failingEmbedder);
    const errors: unknown[] = [];

    const saved = await index.refresh([
        { identifier: 'A', updatedAt: 10, source: 'A' },
        { identifier: 'B', updatedAt: 10, source: 'B' },
    ], { chunkSize: 60, prepare, onEmbedError: (e) => { errors.push(e); } });

    assert.equal(saved, true);
    assert.equal(errors.length, 1);
    assert.deepEqual(await index.load(), [stored[0]]);
});

test('a save replaces the cached index', async (t) => {
    const dir = await folder(t);
    const index = makeIndex(t, dir, stubEmbedder({}).embed);
    await index.save([{ identifier: 'A', updated_at: 1, embedding: encode([1, 0, 0]) }]);
    assert.deepEqual((await index.search(Int8Array.from([1, 0, 0]), 1)).map(r => r.identifier), ['A']);

    await index.save([
        { identifier: 'B', updated_at: 1, embedding: encode([0, 1, 0]) },
        { identifier: 'A', updated_at: 1, embedding: encode([1, 0, 0]) },
    ]);
    assert.deepEqual((await index.search(Int8Array.from([0, 1, 0]), 2)).map(r => r.identifier), ['B', 'A']);
});

test('the facts layout keeps a lookup file, names results from it, and removes an empty index', async (t) => {
    const dir = await folder(t);
    const index = makeIndex(t, dir, stubEmbedder({}).embed, true);
    const lookupPath = path.join(dir, 'embeddings_lookup.json');
    const entries: EmbeddingsEntry[] = [
        { identifier: 'general::0', embedding: encode([1, 0, 0]), updated_at: 3 },
        { identifier: 'general::1', embedding: encode([0, 1, 0]), updated_at: 4 },
    ];

    await index.save(entries);
    // Entries are written as given (the fact base writes its keys in its own order).
    assert.equal(await fs.readFile(path.join(dir, 'embeddings.json'), 'utf-8'), JSON.stringify(entries, null, 2));
    assert.equal(await fs.readFile(lookupPath, 'utf-8'), JSON.stringify(['general::0', 'general::1'], null, 2));
    assert.deepEqual((await index.search(Int8Array.from([0, 1, 0]), 1)).map(r => r.identifier), ['general::1']);

    // Results are named by the lookup file.
    await fs.writeFile(lookupPath, JSON.stringify(['first', 'second']));
    index.invalidate();
    assert.deepEqual((await index.search(Int8Array.from([0, 1, 0]), 1)).map(r => r.identifier), ['second']);

    await index.save([]);
    assert.equal(await fs.readFile(lookupPath, 'utf-8'), '[]');
    await assert.rejects(fs.access(path.join(dir, 'hnsw.idx')));
    assert.deepEqual(await index.search(Int8Array.from([0, 1, 0]), 1), []);

    await index.save(entries);
    await index.reset();
    assert.equal(await fs.readFile(path.join(dir, 'embeddings.json'), 'utf-8'), '[]');
    assert.equal(await fs.readFile(lookupPath, 'utf-8'), '[]');
    await assert.rejects(fs.access(path.join(dir, 'hnsw.idx')));
});
