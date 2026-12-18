import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { generateKeyPairSync } from 'node:crypto';
import { test, type TestContext } from 'node:test';
import '../testing/nativeStubs.js';
import type { CopyRepository, CreaPublishChoice, CreaTransport } from './CreaPublish.js';

const {
    awaitExport, commitCopy, copyToArchive, draftPrune, exportJobOf, listedTimelines, pruneAnswerOf, timelineOption,
    CREA_FOLDER, CREA_INDEX_FILE, CREA_SESSION_FILE,
} = await import('./CreaPublish.js');

const { privateKey: key } = generateKeyPairSync('ed25519');
const target = { archive: '1468691604553597062', submission: '1583393503222824980', key };
const editor = { by: '239078039831445504', name: 'Ed', role: 'editor' as const };
const choice: CreaPublishChoice = { ...editor, leaveOut: [3], at: 1 };

/** The fields of a signed `m1` message. */
function fields(message: string): Record<string, unknown> {
    return JSON.parse(Buffer.from(message.split('.')[1], 'base64url').toString('utf8'));
}

/** A Crea that answers each message from a script, recording what it was sent and how long the bot waited. */
function scripted(answers: Array<unknown | Error>, file = Buffer.from('zip bytes')) {
    const sent: Record<string, unknown>[] = [], waits: number[] = [];
    const transport: CreaTransport = {
        send: async message => {
            sent.push(fields(message));
            const next = answers.shift();
            if (next instanceof Error) throw next;
            return next;
        },
        fetchFile: async message => { sent.push(fields(message)); return file; },
        sleep: async ms => { waits.push(ms); },
    };
    return { transport, sent, waits };
}

const job = (state: string, extra: object = {}) => ({ job: 'J'.repeat(22), state, revision: 'base:1@2', message: null, leftOut: null, needed: null, bytes: null, final: false, ...extra });
const ready = {
    state: 'ready', revision: 'r', draft: {
        timelines: [{ branch: 0, owner: null, ownerName: null, name: 'main', parent: null }, { branch: 3, owner: '1', ownerName: 'Alice', name: 'scratch', parent: 0 }],
        leaveOut: [{ branch: 3, reason: 'an abandoned try' }], keep: [{ branch: 0, reason: 'the device' }], summary: 'One try left out.',
    },
};

test('the prune draft is polled while Crea drafts, as the editor, and read strictly', async () => {
    const { transport, sent, waits } = scripted([{ state: 'drafting', revision: 'r' }, { state: 'drafting', revision: 'r' }, ready]);
    const answer = await draftPrune(transport, target, editor, 90_000, 3_000);
    assert.equal(answer.state, 'ready');
    assert.deepEqual(answer.state === 'ready' ? answer.draft.leaveOut : null, [{ branch: 3, reason: 'an abandoned try' }]);
    assert.deepEqual(waits, [3_000, 3_000]);
    assert.deepEqual(sent.map(m => [m.kind, m.submission, m.by, m.role]), Array(3).fill(['prune', target.submission, editor.by, 'editor']));
    assert.equal(new Set(sent.map(m => m.jti)).size, 3, 'each poll is a fresh message');
    assert.throws(() => pruneAnswerOf({ state: 'ready', draft: { timelines: [{ branch: -1 }], leaveOut: [], keep: [] } }), /unknown shape/);
    assert.throws(() => pruneAnswerOf({ state: 'odd' }), /unknown shape/);
});

test('the draft stops being polled after its wait, answering that Crea is still drafting', async () => {
    const { transport, waits } = scripted(Array(10).fill({ state: 'drafting' }));
    assert.deepEqual(await draftPrune(transport, target, editor, 6_000, 3_000), { state: 'drafting' });
    assert.deepEqual(waits, [3_000, 3_000]);
});

test('an export is polled until done, through crashes Crea retries and an unreachable Crea, and stops on a final refusal', async () => {
    const polls = [1, 2, 3, 4, 5];
    let crea = scripted([job('queued'), new Error('fetch failed'), job('failed', { message: 'The export failed: out of memory' }), job('running'), job('done', { leftOut: [3], needed: [] })]);
    const done = await awaitExport(crea.transport, target, choice, polls);
    assert.equal(done.state, 'done');
    assert.deepEqual(done.leftOut, [3]);
    assert.deepEqual(crea.sent.map(m => m.leaveOut), Array(5).fill([3]));
    assert.deepEqual(crea.waits, [1, 2, 3, 4]);

    crea = scripted([job('failed', { message: 'Timeline 9 does not exist', final: true })]);
    assert.equal((await awaitExport(crea.transport, target, choice, polls)).state, 'failed');
    assert.equal(crea.sent.length, 1, 'a final refusal is not asked again');

    crea = scripted([new Error('Crea answered 403: role')]);
    await assert.rejects(awaitExport(crea.transport, target, choice, polls), /403/);
    assert.equal(exportJobOf(job('failed', { final: true })).final, true);
    assert.throws(() => exportJobOf({ state: 'done' }), /unknown shape/);
});

/** An entry folder inside the working directory (the bot's paths are confined to it), with a recording repository. */
async function entryRepository(t: TestContext, hasEntry = true) {
    const folder = await fs.mkdtemp(path.join(process.cwd(), '.test-crea-entry-'));
    t.after(() => fs.rm(folder, { recursive: true, force: true }));
    const commits: { message: string; paths: string[] }[] = [];
    let locked = 0;
    const repository: CopyRepository = {
        withLock: async work => { locked += 1; try { return await work(); } finally { locked -= 1; } },
        entryOf: async submission => { assert.equal(locked, 1, 'the entry is found under the lock'); return hasEntry && submission === target.submission ? { folder, code: 'LC001' } : null; },
        commitAndPush: async (message, paths) => { assert.equal(locked, 1, 'the commit is made under the lock'); commits.push({ message, paths }); return true; },
    };
    return { folder, commits, repository };
}

test('the copy lands in the entry\'s crea folder in one commit, and a republish replaces it', async (t) => {
    const { folder, commits, repository } = await entryRepository(t);
    assert.equal(await commitCopy(repository, target.submission, { zip: Buffer.from('first'), index: { format: 'crea-index/1', n: 1 } }), true);
    assert.equal(await commitCopy(repository, target.submission, { zip: Buffer.from('second'), index: { format: 'crea-index/1', n: 2 } }), true);
    const zip = path.join(folder, CREA_FOLDER, CREA_SESSION_FILE), index = path.join(folder, CREA_FOLDER, CREA_INDEX_FILE);
    assert.equal(await fs.readFile(zip, 'utf8'), 'second');
    assert.deepEqual(JSON.parse(await fs.readFile(index, 'utf8')), { format: 'crea-index/1', n: 2 });
    assert.deepEqual(commits.map(c => [c.message, c.paths]), Array(2).fill(['LC001: the tested Crea session', [zip, index]]));
    assert.deepEqual((await fs.readdir(path.join(folder, CREA_FOLDER))).sort(), [CREA_INDEX_FILE, CREA_SESSION_FILE], 'no temporary files are left');
});

test('the whole copy: export, fetch both parts, commit; nothing is committed when the export fails or the entry is gone', async (t) => {
    const { folder, commits, repository } = await entryRepository(t);
    const crea = scripted([job('done', { leftOut: [3], needed: [] }), { format: 'crea-index/1' }], Buffer.from('the session'));
    assert.match(await copyToArchive(crea.transport, target, choice, repository, []), /committed/);
    assert.deepEqual(crea.sent.map(m => [m.kind, m.part ?? null]), [['export', null], ['exportFetch', 'zip'], ['exportFetch', 'index']]);
    assert.equal(await fs.readFile(path.join(folder, CREA_FOLDER, CREA_SESSION_FILE), 'utf8'), 'the session');
    assert.equal(commits.length, 1);

    const failing = scripted([job('failed', { message: 'Leaving out every timeline publishes nothing', final: true })]);
    assert.match(await copyToArchive(failing.transport, target, choice, repository, []), /not made: Leaving out every timeline/);
    const gone = await entryRepository(t, false);
    const late = scripted([job('done'), { format: 'crea-index/1' }]);
    assert.match(await copyToArchive(late.transport, target, choice, gone.repository, []), /no published entry/);
    assert.equal(gone.commits.length, 0);
    assert.equal(commits.length, 1);
});

test('the review list shows suggested leave-outs first, at most 25, each with its owner and reason', () => {
    const draft = pruneAnswerOf(ready);
    assert.equal(draft.state, 'ready');
    if (draft.state !== 'ready') return;
    assert.deepEqual(listedTimelines(draft.draft).shown.map(t => t.branch), [3, 0]);
    assert.deepEqual(timelineOption(draft.draft, 3), { label: 'scratch', description: 'by Alice · an abandoned try' });
    assert.deepEqual(timelineOption(draft.draft, 0), { label: 'main', description: 'the device' });
    const many = { ...draft.draft, timelines: Array.from({ length: 30 }, (_, branch) => ({ branch, owner: null, ownerName: null, name: null, parent: null })), leaveOut: [{ branch: 29, reason: '' }], keep: [] };
    const listed = listedTimelines(many);
    assert.equal(listed.shown.length, 25);
    assert.equal(listed.shown[0].branch, 29);
    assert.equal(listed.hidden, 5);
    assert.equal(timelineOption(many, 7).label, 'Timeline 7');
});
