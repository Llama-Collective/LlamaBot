import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { beforeEach, test } from 'node:test';
import { APITokenManager } from './APITokenManager.js';

let dir: string;
beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'llamabot-tokens-'));
    process.chdir(dir);
});

const record = (extra: Record<string, unknown>) => ({ id: 'a', hash: 'h', createdAt: 1, createdByUserId: 'u', createdByUserTag: 't', ...extra });

test('an unreadable token file makes no token valid and is never saved over', async () => {
    await fs.writeFile('t.json', '{"tokens": [');
    const manager = new APITokenManager('t.json');
    await manager.load();
    assert.deepEqual(await manager.listTokens(), []);
    await assert.rejects(manager.createToken('u', 't'), /repair it and restart/);
    assert.equal(await fs.readFile('t.json', 'utf-8'), '{"tokens": [');
});

test('a server-scoped record without a server id matches no server instead of becoming global', async () => {
    await fs.writeFile('t.json', JSON.stringify({ tokens: [record({ scopeType: 'server' })] }));
    const manager = new APITokenManager('t.json');
    await manager.load();
    const [token] = await manager.listTokens();
    assert.equal(token.scopeType, 'server');
    assert.equal(manager.isTokenAllowedForServer(token, '1468691604553597062'), false);
    assert.equal(manager.isTokenAllowedForServer(token, ''), false);
});

test('records from before scopes are global, as before', async () => {
    await fs.writeFile('t.json', JSON.stringify({ tokens: [record({})] }));
    const manager = new APITokenManager('t.json');
    await manager.load();
    const [token] = await manager.listTokens();
    assert.equal(manager.isTokenAllowedForServer(token, '1468691604553597062'), true);
});

test('a created token is saved in the {tokens} format and validates', async () => {
    const manager = new APITokenManager('t.json');
    await manager.load();
    const { token } = await manager.createToken('u', 't', 'label', { type: 'server', serverId: '1468691604553597062' });
    assert.ok(await manager.validateToken(token));
    assert.equal(JSON.parse(await fs.readFile('t.json', 'utf-8')).tokens.length, 1);
});
