import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { beforeEach, test } from 'node:test';
import { writeFileAtomic } from '../utils/AtomicFile.js';
import { Config, ConfigManager, isArrayOrNull, isOneOf } from './ConfigManager.js';

const NAME = new Config('name', '');
const TAGS = new Config<{ name: string }[] | null>('tags', null, isArrayOrNull);
const STATUS = new Config('status', 'new', isOneOf(['new', 'accepted']));

let dir: string;
beforeEach(async () => {
    dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'llamabot-config-')));
    process.chdir(dir); // ConfigManager confines paths to the working directory, as the bot runs.
});

const read = (name: string) => fs.readFile(path.join(dir, name), 'utf-8');

test('an unchanged file is never rewritten, and unknown keys and order round-trip', async () => {
    const text = JSON.stringify({ status: 'new', blacklistedUsers: [{ id: '1' }], name: 'x', on_holded: false }, null, 2);
    await fs.writeFile('a.json', text);
    const before = (await fs.stat('a.json')).mtimeMs;
    const manager = await new ConfigManager('a.json').loadConfig();
    assert.equal(manager.needsSave(), false);
    await manager.saveConfig();
    assert.equal((await fs.stat('a.json')).mtimeMs, before);
    manager.setConfig(NAME, 'y');
    await manager.saveConfig();
    assert.equal(await read('a.json'), JSON.stringify({ status: 'new', blacklistedUsers: [{ id: '1' }], name: 'y', on_holded: false }, null, 2));
});

test('a file that is not valid JSON is kept, copied aside and never saved over', async () => {
    await fs.writeFile('b.json', '{ "name": "x", trunc');
    const manager = await new ConfigManager('b.json').loadConfig();
    assert.match(manager.getUnreadableReason() ?? '', /not valid JSON/);
    assert.equal(manager.getConfig(NAME), '');
    manager.setConfig(NAME, 'overwrite');
    await manager.saveConfig();
    assert.equal(await read('b.json'), '{ "name": "x", trunc');
    const copies = (await fs.readdir(dir)).filter(name => name.startsWith('b.json.unreadable-'));
    assert.equal(copies.length, 1);
    assert.equal(await read(copies[0]), '{ "name": "x", trunc');
});

test('a JSON value that is not an object is treated as unreadable', async () => {
    await fs.writeFile('c.json', '[1, 2]');
    const manager = await new ConfigManager('c.json').loadConfig();
    assert.match(manager.getUnreadableReason() ?? '', /not a JSON object/);
    manager.setConfig(NAME, 'x');
    await manager.saveConfig();
    assert.equal(await read('c.json'), '[1, 2]');
});

test('a missing file with nothing set creates no file; once set, it is written', async () => {
    const manager = await new ConfigManager('d.json').loadConfig();
    assert.equal(manager.getUnreadableReason(), null);
    await manager.saveConfig();
    await assert.rejects(fs.stat('d.json'));
    manager.setConfig(NAME, 'x');
    await manager.saveConfig();
    assert.equal(await read('d.json'), JSON.stringify({ name: 'x' }, null, 2));
});

test('a change made through a returned object is saved, even after an earlier save', async () => {
    await fs.writeFile('e.json', JSON.stringify({ tags: [{ name: 'a' }] }, null, 2));
    const manager = await new ConfigManager('e.json').loadConfig();
    const tags = manager.getConfig(TAGS)!;
    manager.setConfig(TAGS, tags);
    await manager.saveConfig();
    tags.push({ name: 'b' }); // Mutated after the save, without setConfig: still written by the next save.
    await manager.saveConfig();
    assert.deepEqual(JSON.parse(await read('e.json')), { tags: [{ name: 'a' }, { name: 'b' }] });
});

test('a value set while a save is writing is written by the next save', async () => {
    const manager = await new ConfigManager('f.json').loadConfig();
    manager.setConfig(NAME, 'one');
    const first = manager.saveConfig();
    manager.setConfig(NAME, 'two');
    await first;
    await manager.saveConfig();
    assert.equal(JSON.parse(await read('f.json')).name, 'two');
});

test('a stored value of the wrong shape gives the default and is kept in the file', async () => {
    const text = JSON.stringify({ status: 'lost', tags: 'oops', name: 'x' }, null, 2);
    await fs.writeFile('g.json', text);
    const manager = await new ConfigManager('g.json').loadConfig();
    assert.equal(manager.getConfig(STATUS), 'new');
    assert.equal(manager.getConfig(TAGS), null);
    assert.deepEqual(manager.rejectedKeys([NAME, TAGS, STATUS] as Config<unknown>[]).sort(), ['status', 'tags']);
    manager.setConfig(NAME, 'y');
    await manager.saveConfig();
    assert.deepEqual(JSON.parse(await read('g.json')), { status: 'lost', tags: 'oops', name: 'y' });
});

test('defaults are copies, so changing one does not change the next', async () => {
    const manager = await new ConfigManager('h.json').loadConfig();
    const LIST = new Config<string[]>('list', []);
    manager.getConfig(LIST).push('x');
    assert.deepEqual(manager.getConfig(LIST), []);
});

test('a Config with a null default must say what it accepts', () => {
    assert.throws(() => new Config<string | null>('x', null), /must say what it accepts/);
});

test('atomic writes to one file run in order and leave no temporary files', async () => {
    await Promise.all(Array.from({ length: 20 }, (_, i) => writeFileAtomic(path.join(dir, 'w.json'), String(i))));
    assert.equal(await read('w.json'), '19');
    assert.deepEqual((await fs.readdir(dir)).filter(name => name.includes('.tmp-')), []);
});

test('an atomic write keeps the replaced file\'s permissions', async () => {
    await fs.writeFile('p.json', 'old');
    await fs.chmod('p.json', 0o640);
    await writeFileAtomic(path.join(dir, 'p.json'), 'new');
    assert.equal((await fs.stat('p.json')).mode & 0o777, 0o640);
});

test('undoing a change while its save is pending still writes the restored value', async () => {
    const manager = await new ConfigManager('undo.json').loadConfig();
    manager.setConfig(NAME, 'original');
    await manager.saveConfigOrThrow();
    manager.setConfig(NAME, 'temporary');
    const first = manager.saveConfigOrThrow();
    manager.setConfig(NAME, 'original');
    const second = manager.saveConfigOrThrow();
    await Promise.all([first, second]);
    assert.equal(JSON.parse(await read('undo.json')).name, 'original');
    assert.equal(manager.needsSave(), false);
});

test('removing the last setting while creating the file does not leave it on disk', async () => {
    const manager = await new ConfigManager('empty.json').loadConfig();
    manager.setConfig(NAME, 'temporary');
    const first = manager.saveConfigOrThrow();
    manager.deleteConfig(NAME);
    await Promise.all([first, manager.saveConfigOrThrow()]);
    assert.deepEqual(JSON.parse(await read('empty.json')), {});
    assert.equal(manager.needsSave(), false);
});

test('concurrent saves of identical data share one write and recover from write failure', async () => {
    const manager = await new ConfigManager('queued.json').loadConfig();
    let writes = 0;
    manager.setChangeListener(() => { writes++; });
    manager.setConfig(NAME, 'one');
    await fs.mkdir('queued.json');
    const failed = await Promise.allSettled([manager.saveConfigOrThrow(), manager.saveConfigOrThrow()]);
    assert.ok(failed.every(save => save.status === 'rejected'));
    assert.equal(manager.isSaving, false);
    assert.equal(manager.needsSave(), true);
    await fs.rmdir('queued.json');
    await Promise.all([manager.saveConfigOrThrow(), manager.saveConfigOrThrow()]);
    assert.equal(writes, 1);
    assert.equal(manager.isSaving, false);
    assert.equal(manager.needsSave(), false);
});

test('save listeners receive the values that reached disk even during a later unsaved edit', async () => {
    const manager = await new ConfigManager('observer.json').loadConfig();
    const seen: string[] = [];
    manager.setChangeListener(() => manager.getConfig(NAME), value => seen.push(value));
    manager.setConfig(NAME, 'first');
    const saving = manager.saveConfigOrThrow();
    manager.setConfig(NAME, 'second');
    await saving;
    assert.deepEqual(seen, ['first']);
    await manager.saveConfigOrThrow();
    assert.deepEqual(seen, ['first', 'second']);
});
