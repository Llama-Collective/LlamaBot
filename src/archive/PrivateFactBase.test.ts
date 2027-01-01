import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import '../testing/nativeStubs.js';
import type { VectorIndex, VectorIndexStore } from './EmbeddingIndex.js';
import type { QAFactSheet } from './PrivateFactBase.js';

const { PrivateFactBase } = await import('./PrivateFactBase.js');

/** A vector index kept as JSON (the real one is hnswlib's, a native addon). */
const jsonStore: VectorIndexStore = {
    async write(vectors, filePath) {
        await fs.writeFile(filePath, JSON.stringify(vectors.map(v => Array.from(v))));
    },
    async read(): Promise<VectorIndex> {
        return { searchKnn: () => ({ neighbors: [], distances: [] }) };
    },
};

/** An embedder that records each text it is asked for. */
function recordingEmbedder() {
    const texts: string[] = [];
    const embed = async (batch: string[]) => {
        texts.push(...batch);
        return { embeddings: batch.map(() => Buffer.from(Int8Array.from([1, 0, 0]).buffer).toString('base64')) };
    };
    return { embed, texts };
}

/** A fact folder inside the working directory, as the bot's workspace paths require. */
async function factFolder(t: TestContext): Promise<string> {
    const dir = await fs.mkdtemp(path.join(process.cwd(), '.test-facts-'));
    t.after(() => fs.rm(dir, { recursive: true, force: true }));
    return dir;
}

const fact = (n: number): QAFactSheet => ({ question: `question ${n}`, answer: `answer ${n}`, category: 'redstone', citations: [] });

test('editing a fact rewrites only that fact, keeping the rest of its category', async (t) => {
    const dir = await factFolder(t);
    await fs.writeFile(path.join(dir, 'redstone.json'), JSON.stringify([fact(0), fact(1), fact(2)], null, 2));
    const embedder = recordingEmbedder();
    const facts = new PrivateFactBase(path.relative(process.cwd(), dir), { embedder: embedder.embed, store: jsonStore });
    t.after(() => facts.dispose());
    await facts.ready;
    assert.equal(facts.isFactBaseEnabled(), true);

    const edited: QAFactSheet = { ...fact(1), answer: 'a better answer' };
    await facts.updateFact('redstone::1', edited);

    const stored = JSON.parse(await fs.readFile(path.join(dir, 'redstone.json'), 'utf-8')) as QAFactSheet[];
    assert.deepEqual(stored, [fact(0), edited, fact(2)]);
    assert.deepEqual(await facts.getFact('redstone::1'), edited);
    assert.ok(embedder.texts.includes('Q: question 1\nA: a better answer'), 'the edited fact is embedded again');
});

test('an edit naming a fact past the end of its category changes nothing', async (t) => {
    const dir = await factFolder(t);
    const original = JSON.stringify([fact(0)], null, 2);
    await fs.writeFile(path.join(dir, 'redstone.json'), original);
    const facts = new PrivateFactBase(path.relative(process.cwd(), dir), { embedder: recordingEmbedder().embed, store: jsonStore });
    t.after(() => facts.dispose());
    await facts.ready;

    await facts.updateFact('redstone::5', fact(5));
    assert.equal(await fs.readFile(path.join(dir, 'redstone.json'), 'utf-8'), original);
});
