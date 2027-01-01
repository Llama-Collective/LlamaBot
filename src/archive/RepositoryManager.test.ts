import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { test } from 'node:test';
import type { GuildHolder } from '../GuildHolder.js';
import { GuildConfigs } from '../config/GuildConfigs.js';
import '../testing/nativeStubs.js';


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
    await assert.rejects(manager.withRepoLock(() => manager.commitAndPush('missing file', path.join(archive, 'missing.json'))));
});

test('a guide decision commits the item and rendered Markdown together to the local archive remote', async () => {
    const { root, manager, remote } = await setup();
    await manager.init();
    const { changeGuides } = await import('../guides/GuideStore.js');
    const { fakeGuild } = await import('../testing/FakeGuild.js');
    const holder = fakeGuild(['testingGuides']);
    Object.assign(holder, { getRepositoryManager: () => manager, getGuildFolder: () => path.join(root, 'guild') });
    await changeGuides(holder, 'add a check', files => {
        files.items.push({
            id: 'g-check', scope: { category: 'IS' }, kind: 'check', strength: 'should', text: 'Check the output chest.',
            evidence: [], rationale: 'A maintainer added this.', status: 'accepted', history: [{ by: 'editor', action: 'added', at: 1 }],
        });
        return true;
    });
    const revision = (await git(remote, 'rev-parse', manager.getBranchName())).trim();
    assert.match(await git(remote, 'show', `${revision}:guides/IS.md`), /Check the output chest/);
    const saved = JSON.parse(await git(remote, 'show', `${revision}:guides/items.json`));
    assert.equal(saved[0].history[0].by, 'editor');
    await changeGuides(holder, 'promote the existing check', files => {
        files.items[0].scope = { guild: true };
        files.items[0].history.push({ by: 'editor', action: 'edited', at: 2 });
        return true;
    });
    const updated = (await git(remote, 'rev-parse', manager.getBranchName())).trim();
    const local = await git(remote, 'show', `${updated}:guides/IS.md`);
    assert.match(local, /server-wide\.md/);
    assert.doesNotMatch(local, /Check the output chest/);
    assert.match(await git(remote, 'show', `${updated}:guides/server-wide.md`), /Check the output chest/);
    const items = JSON.parse(await git(remote, 'show', `${updated}:guides/items.json`));
    assert.equal(items.length, 1);
    assert.equal(items[0].id, 'g-check');
    assert.equal(items[0].scope.guild, true);
    assert.equal(items[0].history[0].by, 'editor');
    assert.equal(manager.getLastPushError(), null);
});

test('guide migration keeps staff history outside Git and publishes only accepted checks and their evidence', async (t) => {
    const { root, manager, remote, archive } = await setup();
    await manager.init();
    const { changeGuides, readGuides, syncPublishedGuides } = await import('../guides/GuideStore.js');
    const { fakeGuild } = await import('../testing/FakeGuild.js');
    const holder = fakeGuild(['testingGuides']);
    Object.assign(holder, { getRepositoryManager: () => manager, getGuildFolder: () => path.join(root, 'guild') });
    const dir = path.join(archive, 'guides');
    const statuses = ['proposed', 'rejected', 'accepted', 'candidate', 'retired'] as const;
    const observations = statuses.map((id, i) => ({
        id: 'o-' + id, text: 'Evidence for ' + id, at: i, category: 'IS', submissionId: String(i), cites: [{ timeline: i }],
    }));
    const items = statuses.map((status, i) => ({
        id: 'g-' + status, status, kind: 'check', text: 'Instruction for ' + status, scope: { category: status === 'accepted' ? 'IS' : 'SECRET' },
        strength: 'must', rationale: 'Rationale for ' + status, history: [], evidence: [observations[i].id],
    }));
    items[1].evidence.push(observations[2].id); // Shared evidence stays available to both records.
    await fs.mkdir(dir);
    await fs.writeFile(path.join(dir, 'items.json'), JSON.stringify(items));
    await fs.writeFile(path.join(dir, 'observations.json'), JSON.stringify(observations));
    await fs.writeFile(path.join(dir, 'charter.md'), 'Custom charter\n');
    await manager.withRepoLock(() => manager.commitAndPush('Legacy guides', dir));
    const branch = manager.getBranchName();
    const head = () => git(remote, 'rev-parse', branch);
    const published = async (name: string) => JSON.parse(await git(remote, 'show', `${branch}:guides/${name}.json`));
    const legacy = await head();
    const file = path.join(root, 'guild', 'guide-review.json');
    // Failure before saving the private copy must leave every original intact.
    await fs.mkdir(file);
    await assert.rejects(syncPublishedGuides(holder));
    assert.equal(await head(), legacy);
    assert.deepEqual(JSON.parse(await fs.readFile(path.join(dir, 'items.json'), 'utf8')), items);
    await fs.rmdir(file);
    // Simulate a restart between replacing the public files and committing them.
    const write = t.mock.method(manager, 'commitAndPush', async () => { throw new Error('commit interrupted'); });
    await assert.rejects(syncPublishedGuides(holder), /commit interrupted/);
    assert.equal(await head(), legacy);
    assert.deepEqual(await readGuides(holder), { items, observations, charter: 'Custom charter' });
    write.mock.restore();
    await syncPublishedGuides(holder);
    const migrated = await head();
    assert.notEqual(migrated, legacy);
    assert.deepEqual(await published('items'), [items[2]]);
    assert.deepEqual(await published('observations'), [observations[2]]);
    assert.deepEqual(await readGuides(holder), { items, observations, charter: 'Custom charter' });
    assert.equal((await fs.stat(file)).mode & 0o777, 0o600);
    assert.equal(JSON.parse(await fs.readFile(file, 'utf8')).publish, undefined);
    assert.doesNotMatch(await git(remote, 'ls-tree', '-r', '--name-only', branch), /guide-review|SECRET/);
    assert.doesNotMatch(await git(remote, 'show', `${branch}:guides/IS.md`), /proposed|rejected|candidate|retired/);
    await syncPublishedGuides(holder);
    await changeGuides(holder, 'private rejection', files => {
        files.items[0].status = 'rejected';
        files.items[0].reason = 'Confidential explanation';
        return true;
    });
    assert.equal(await head(), migrated);
    assert.equal((await readGuides(holder)).items[0].reason, 'Confidential explanation');
    await changeGuides(holder, 'retire a check', files => {
        files.items[2].status = 'retired';
        return true;
    });
    assert.deepEqual(await published('items'), []);
    assert.deepEqual(await published('observations'), []);
    assert.doesNotMatch(await git(remote, 'show', `${branch}:guides/IS.md`), /Instruction for/);
    assert.deepEqual((await readGuides(holder)).observations, observations);
    assert.equal((await git(archive, 'status', '--porcelain', '--', 'guides')).trim(), '');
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
