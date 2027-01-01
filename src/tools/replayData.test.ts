import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { replay, strayFiles } from './replayData.js';

async function layout(files: Record<string, string>): Promise<string> {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'llamabot-replay-'));
    for (const [relative, text] of Object.entries(files)) {
        await fs.mkdir(path.dirname(path.join(root, relative)), { recursive: true });
        await fs.writeFile(path.join(root, relative), text);
    }
    process.chdir(root); // ConfigManager confines paths to the working directory, as the bot runs.
    return root;
}

test('files written by ConfigManager replay cleanly', async () => {
    const root = await layout({
        'config/123/config.json': JSON.stringify({ guildName: 'A', blacklistedUsers: [] }, null, 2),
        'config/123/submissions/456/submission.json': JSON.stringify({ name: 'x', on_holded: false }, null, 2),
        'config/123/submissions/456/revisions/789.json': '{"id":"789"}',
        'config/123/archive/config.json': JSON.stringify({ postStyle: {} }, null, 2),
    });
    const { counts, findings, unknownKeys } = await replay(root);
    assert.deepEqual(findings, []);
    assert.deepEqual([...unknownKeys], [['guild-config: blacklistedUsers', 1]]);
    assert.deepEqual(counts, { 'guild-config': 1, submission: 1, revision: 1, 'repository-config': 1, 'other-json': 0 });
});

test('unparsable files and files that would be rewritten are reported', async () => {
    const root = await layout({
        'config/123/config.json': '{"guildName":"A"}',
        'config/123/submissions/456/submission.json': '{ broken',
    });
    const problems = (await replay(root)).findings.map(finding => [finding.kind, finding.problem.split(' ')[0]]);
    assert.deepEqual(problems.sort(), [['guild-config', 'ConfigManager'], ['guild-config', 'would'], ['submission', 'does']]);
});

test('values of the wrong shape are reported', async () => {
    const root = await layout({ 'config/123/submissions/456/submission.json': JSON.stringify({ status: 'lost', tags: 'x' }, null, 2) });
    const problems = (await replay(root)).findings.map(finding => finding.problem).sort();
    assert.deepEqual(problems, ['value of status is not accepted by its Config', 'value of tags is not accepted by its Config']);
});

test('the staging cleanup check finds bot leftovers while skipping private Crea records and symlinks', async () => {
    const root = await layout({
        'config/123/submissions/456/crea-testing/private.part': '',
        'config/123/submissions/456/crea-testing/private.json': '{broken',
        'config/123/submissions/456/attachments/real.part': '',
        'config/123/archive/.tmp-incomplete': '',
        'config/123/config.json.unreadable-1': '',
    });
    const dir = path.join(root, 'config/123');
    await fs.symlink(path.join(dir, 'submissions/456/crea-testing'), path.join(dir, 'alias'), 'dir');
    assert.deepEqual((await strayFiles(dir)).sort(), [
        'archive/.tmp-incomplete', 'config.json.unreadable-1', 'submissions/456/attachments/real.part',
    ]);
    assert.deepEqual((await replay(root)).findings, []);
});
