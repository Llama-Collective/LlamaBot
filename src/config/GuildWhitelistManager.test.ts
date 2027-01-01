import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { beforeEach, test } from 'node:test';
import { GuildWhitelistManager } from './GuildWhitelistManager.js';

const A = '1468691604553597062', B = '1325008017015701504';
let dir: string;
beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'llamabot-whitelist-'));
    process.chdir(dir);
});

test('the stored formats load: {guildIds} and a bare list', async () => {
    await fs.writeFile('w.json', JSON.stringify({ guildIds: [A] }));
    const object = new GuildWhitelistManager('w.json'); await object.load();
    assert.equal(object.isGuildAllowed(A), true); assert.equal(object.isGuildAllowed(B), false);
    await fs.writeFile('l.json', JSON.stringify([B]));
    const list = new GuildWhitelistManager('l.json'); await list.load();
    assert.deepEqual(list.getGuildIds(), [B]);
});

test('no file and an empty list allow every guild, as before', async () => {
    const missing = new GuildWhitelistManager('none.json'); await missing.load();
    assert.equal(missing.isGuildAllowed(A), true);
    await fs.writeFile('e.json', JSON.stringify({ guildIds: [] }));
    const empty = new GuildWhitelistManager('e.json'); await empty.load();
    assert.equal(empty.isGuildAllowed(A), true);
});

test('an unreadable file fails closed and is never saved over', async () => {
    await fs.writeFile('bad.json', '{"guildIds": ["1468691604553597062"');
    const manager = new GuildWhitelistManager('bad.json'); await manager.load();
    assert.match(manager.getUnreadableReason() ?? '', /not valid JSON/);
    assert.equal(manager.isEnforced(), true);
    assert.equal(manager.isGuildAllowed(A), false);
    await assert.rejects(manager.addGuild(B), /repair it and restart/);
    await assert.rejects(manager.removeGuild(A), /repair it and restart/);
    await assert.rejects(manager.clear(), /repair it and restart/);
    assert.equal(await fs.readFile('bad.json', 'utf-8'), '{"guildIds": ["1468691604553597062"');
});

test('a document of the wrong shape fails closed', async () => {
    await fs.writeFile('n.json', '"1468691604553597062"');
    const manager = new GuildWhitelistManager('n.json'); await manager.load();
    assert.equal(manager.isGuildAllowed(A), false);
});

test('changes are written in the {guildIds} format, sorted', async () => {
    const manager = new GuildWhitelistManager('s.json'); await manager.load();
    await manager.addGuild(A); await manager.addGuild(B);
    assert.equal(await fs.readFile('s.json', 'utf-8'), JSON.stringify({ guildIds: [B, A] }, null, 2));
});
