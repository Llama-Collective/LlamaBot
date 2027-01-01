import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { createServer } from 'node:http';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { gzipSync, gunzipSync } from 'node:zlib';
import nbt from 'prismarine-nbt';
import type { Entry } from 'yauzl';
import { worldLevel, zipFixture } from '../../testing/ZipFixture.js';
import { copyManagedFile, replaceManagedFile, writeFileAtomic } from '../AtomicFile.js';
import { fileLeaf, managedFile, mediaPath, privateDirectory } from '../SafePath.js';
import { inspectAttachmentZip, optimizeWorldsInZip } from '../WDLUtils.js';
import { ArchiveBudget, ArchiveLimit } from './ArchiveBudget.js';
import { downloadToFile, DownloadTooLargeError } from './Download.js';
import { parseNbtWithLimit } from './NbtMetadata.js';

async function setup(t: TestContext) {
    const dir = await privateDirectory(process.cwd(), 'test-media-');
    t.after(() => fs.rm(dir, { force: true, recursive: true }));
    return dir;
}

test('media paths allow only leaf keys and the specific published layout', () => {
    for (const name of ['', '.', '..', '.git', '.gitattributes', 'file.', '/file', 'one/two', 'one\\two', 'x:y', 'NUL', 'a'.repeat(256)]) {
        assert.throws(() => fileLeaf(name), /filename/);
    }
    const folder = path.resolve('archive');
    assert.equal(mediaPath(folder, 'attachments/A.crea.zip', true), path.join(folder, 'attachments', 'A.crea.zip'));
    assert.throws(() => mediaPath(folder, 'attachments/A.crea.zip'));
    assert.throws(() => mediaPath(folder, 'other/notes.zip', true));
    assert.throws(() => mediaPath(folder, 'attachments/sub/notes.zip', true));
});

test('nested writes check the directory before creating children and refuse linked files', async t => {
    const root = await setup(t);
    const real = await privateDirectory(root, 'real-');
    const original = path.join(real, 'file');
    await writeFileAtomic(original, 'old');
    const dirLink = path.join(root, 'alias'), link = path.join(root, 'file'), copy = path.join(root, 'other');
    await fs.symlink(real, dirLink, 'dir');
    await fs.symlink(original, link, 'file');
    await assert.rejects(writeFileAtomic(path.join(dirLink, 'new', 'item'), 'data'), /directory/);
    await assert.rejects(writeFileAtomic(link, 'data'), /Unsafe managed file/);
    await fs.link(original, copy);
    await assert.rejects(writeFileAtomic(copy, 'data'), /Unsafe managed file/);
    await assert.rejects(copyManagedFile(copy, path.join(root, 'destination')), /Unsafe managed file/);
    assert.deepEqual(await fs.readdir(real), ['file']);
    assert.equal(await fs.readFile(original, 'utf8'), 'old');
});

test('failed writes and bounded streaming downloads preserve the prior file and remove only their own scratch file', async t => {
    const root = await setup(t), file = path.join(root, 'file');
    await writeFileAtomic(file, 'old');
    await assert.rejects(replaceManagedFile(file, async handle => {
        await handle.writeFile('new');
        throw new Error('cancel');
    }), /cancel/);
    const server = createServer((_, response) => { response.write('hello'); response.end(' world'); });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    t.after(() => { server.close(); });
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    const url = `http://127.0.0.1:${address.port}/`;
    await assert.rejects(downloadToFile(url, file, 6), DownloadTooLargeError);
    await assert.rejects(downloadToFile(url, file, Number.NaN), /Invalid download limit/);
    assert.equal(await fs.readFile(file, 'utf8'), 'old');
    assert.deepEqual(await fs.readdir(root), ['file']);
    await downloadToFile(url, file, 11);
    assert.equal(await fs.readFile(file, 'utf8'), 'hello world');
});

test('the same inspection allowance covers sibling ZIPs and their gzip-compressed metadata', async () => {
    const level = worldLevel('1.21.1');
    const child = zipFixture({ 'level.dat': level });
    const pair = zipFixture({ 'one.zip': child, 'two.zip': child });
    const bytes = (child.length + level.length + gunzipSync(level).length) * 2;
    const inspect = (remainingBytes: number) => inspectAttachmentZip(pair, { perEntryLimit: 4096, remainingBytes });
    // Small buffers can be slightly bigger compressed than uncompressed.
    const allowance = bytes + Math.max(0, level.length - gunzipSync(level).length);
    assert.equal((await inspect(allowance)).worlds.length, 2);
    await assert.rejects(inspect(bytes - 1), ArchiveLimit);
    await assert.rejects(inspectAttachmentZip(pair, { remainingBytes: bytes, perEntryLimit: child.length - 1 }), ArchiveLimit);
});

test('metadata preflight checks size, expansion and declared directory budgets without inflating data', () => {
    const budget = new ArchiveBudget(false);
    const header = { compressedSize: 4096, uncompressedSize: 8192, extraFieldLength: 0, fileCommentLength: 0 } as Entry;
    budget.charge(header, 32);
    assert.throws(() => budget.charge({ ...header, uncompressedSize: 8 * 1024 * 1024 } as Entry, 32), ArchiveLimit);
    assert.throws(() => budget.charge({ ...header, uncompressedSize: -1 } as Entry, 32), ArchiveLimit);
    budget.entries = 0;
    assert.throws(() => budget.charge(header, 32), ArchiveLimit);
});

test('schematic metadata skips block arrays and observes the exact decompressed ceiling', async () => {
    const bytes = nbt.writeUncompressed({ name: '', type: 'compound', value: {
        DataVersion: { type: 'int', value: 3105 },
        BlockData: { type: 'byteArray', value: [1, 2, 3, 4, 5] },
        size: { type: 'list', value: { type: 'int', value: [2, 2, 1] } },
        Metadata: { type: 'compound', value: { EnclosingSize: { type: 'compound', value: { x: { type: 'int', value: 2 } } } } },
    } });
    for (const source of [bytes, gzipSync(bytes)]) {
        const meta = await parseNbtWithLimit(source, 4096);
        assert.deepEqual([...meta.values()], [3105, 2, 2, 1, 2]);
        assert.ok(!meta.has('BlockData'));
    }
    await assert.rejects(parseNbtWithLimit(gzipSync(bytes), bytes.length - 1), ArchiveLimit);
});

test('optimization repacks nested worlds inside one private job, without replacing earlier output', async t => {
    const folder = await setup(t);
    const source = path.join(folder, 'original.zip');
    const level = worldLevel('1.21.1');
    await fs.writeFile(source, zipFixture({ 'backup.zip': zipFixture({ 'indicator/level.dat': level }) }));
    const optimized = await optimizeWorldsInZip(source, folder);
    assert.deepEqual((await inspectAttachmentZip(optimized.zipPath)).worlds, optimized.worlds);
    assert.ok(await managedFile(optimized.zipPath));
    await assert.rejects(optimizeWorldsInZip(source, folder), /already exists/);
    assert.deepEqual((await fs.readdir(folder)).sort(), ['optimized.zip', 'original.zip']);
});

test('a refused member leaves no extracted files or partly packed result', async t => {
    const folder = await setup(t);
    const source = path.join(folder, 'original.zip');
    await fs.writeFile(source, zipFixture({ 'indicator/level.dat': worldLevel('1.21'), 'indicator/./level.dat': 'duplicate' }));
    await assert.rejects(optimizeWorldsInZip(source, folder), /Duplicate/);
    assert.deepEqual(await fs.readdir(folder), ['original.zip']);
});
