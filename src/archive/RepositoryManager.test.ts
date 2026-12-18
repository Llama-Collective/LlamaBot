import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import { registerHooks } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { test } from 'node:test';
import type { GuildHolder } from '../GuildHolder.js';
import { GuildConfigs } from '../config/GuildConfigs.js';

// hnswlib-node is a native addon that need not be built for the Node running the tests, and nothing tested here
// uses embeddings: resolve it to an empty stand-in.
const HNSW_STUB = 'data:text/javascript,' + encodeURIComponent('export class HierarchicalNSW {} export default { HierarchicalNSW };');
registerHooks({
    resolve(specifier, context, next) {
        if (specifier === 'hnswlib-node') {
            return { url: HNSW_STUB, format: 'module', shortCircuit: true };
        }
        return next(specifier, context);
    },
});
const { RepositoryManager } = await import('./RepositoryManager.js');

const exec = promisify(execFile);
const git = async (cwd: string, ...args: string[]) => (await exec('git', args, { cwd })).stdout;

const TOKEN = 'ghs_FAKEINSTALLATIONTOKEN0123456789';
const GITHUB_URL = 'https://github.com/owner/repo.git';

/** A local repository whose origin still has a token in its URL (as older versions left it), pushing to a local bare remote. */
async function setup() {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'llamabot-repo-')));
    process.chdir(root); // RepositoryManager confines paths to the working directory, as the bot runs.
    const remote = path.join(root, 'remote.git');
    await exec('git', ['init', '--bare', '-q', remote]);
    const archive = path.join(root, 'guild', 'archive');
    await fs.mkdir(archive, { recursive: true });
    await git(archive, 'init', '-q');
    await git(archive, 'remote', 'add', 'origin', `https://x-access-token:${TOKEN}@github.com/owner/repo.git`);
    // Pushes to the GitHub URL go to the local bare repository instead: no network.
    await git(archive, 'config', `url.file://${remote}.insteadOf`, GITHUB_URL);

    const guildHolder = {
        getGuildFolder: () => path.join(root, 'guild'),
        getConfigManager: () => ({ getConfig: (config: unknown) => config === GuildConfigs.GITHUB_REPO_URL ? 'https://github.com/owner/repo' : undefined }),
        getBot: () => ({ getGithubInstallationToken: async () => TOKEN }),
    } as unknown as GuildHolder;
    const manager = new RepositoryManager(guildHolder, archive);
    return { root, remote, archive, manager };
}

test('init rewrites a token-bearing origin to the token-free URL and pushes', async () => {
    const { remote, archive, manager } = await setup();
    await manager.init();

    assert.equal(manager.isReady(), true);
    assert.equal((await git(archive, 'config', '--get', 'remote.origin.url')).trim(), GITHUB_URL);
    const gitConfig = await fs.readFile(path.join(archive, '.git', 'config'), 'utf-8');
    assert.ok(!gitConfig.includes(TOKEN));
    assert.ok(!gitConfig.toLowerCase().includes('extraheader'));
    assert.equal(manager.getLastPushError(), null);
    const branch = manager.getBranchName();
    assert.match(await git(remote, 'log', '--format=%s', branch), /Initial commit: add \.gitattributes for LFS/);
    assert.equal((await git(archive, 'log', '-1', '--format=%an <%ae>')).trim(), 'llamabot-archiver[bot] <217070326+llamabot-archiver[bot]@users.noreply.github.com>');
});

test('commitAndPush commits everything staged with a multi-line message, and requires the lock', async () => {
    const { remote, archive, manager } = await setup();
    await manager.init();

    await assert.rejects(manager.add(path.join(archive, 'x')), /must run while holding the repository lock/);
    await assert.rejects(manager.commitAndPush('outside'), /must run while holding the repository lock/);

    const committed = await manager.withRepoLock(async () => {
        await fs.mkdir(path.join(archive, 'Archive', 'ABC'), { recursive: true });
        await fs.writeFile(path.join(archive, 'Archive', 'ABC', 'data.json'), '{}');
        await fs.writeFile(path.join(archive, 'persistent.idx'), 'idx');
        await manager.add(path.join(archive, 'Archive', 'ABC', 'data.json'));
        await manager.add(path.join(archive, 'persistent.idx'));
        return manager.commitAndPush('Retracted entry "A" (ABC001)\nReason: duplicate');
    });
    assert.equal(committed, true);
    assert.equal((await git(archive, 'diff', '--cached', '--name-only')).trim(), '', 'nothing is left staged');
    assert.equal((await git(remote, 'log', '-1', '--format=%B', manager.getBranchName())).trim(), 'Retracted entry A (ABC001)\nReason: duplicate');

    // Nothing staged: no commit.
    assert.equal(await manager.withRepoLock(() => manager.commitAndPush('nothing')), false);
});

test('a failed push is recorded redacted, logged once, and retried by the next transaction', async (t) => {
    const { remote, archive, manager } = await setup();
    await manager.init();
    const logged: string[] = [];
    t.mock.method(console, 'error', (...args: unknown[]) => { logged.push(args.map(String).join(' ')); });

    await fs.rename(remote, `${remote}.away`);
    for (const name of ['a', 'b']) {
        await manager.withRepoLock(async () => {
            await fs.writeFile(path.join(archive, name), name);
            await manager.add(path.join(archive, name));
            assert.equal(await manager.commitAndPush(`Add ${name}`), true);
        });
    }
    const failure = manager.getLastPushError();
    assert.ok(failure);
    assert.ok(failure.at > 0);
    assert.ok(!failure.message.includes(TOKEN));
    assert.equal(logged.length, 1, 'the same failure is logged once');
    assert.ok(!logged[0].includes(TOKEN));

    await assert.rejects(manager.withRepoLock(() => manager.push()), (e: Error) => !e.message.includes(TOKEN));

    await fs.rename(`${remote}.away`, remote);
    // Nothing to commit, but the earlier failure makes the transaction push again.
    await manager.withRepoLock(() => manager.commitAndPush('nothing new'));
    assert.equal(manager.getLastPushError(), null);
    assert.match(await git(remote, 'log', '--format=%s', manager.getBranchName()), /Add b\nAdd a/);
});
