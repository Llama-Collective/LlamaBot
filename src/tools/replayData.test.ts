import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { replay } from './replayData.js';

async function layout(files: Record<string, string>): Promise<string> {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'llamabot-replay-'));
    for (const [relative, text] of Object.entries(files)) {
        await fs.mkdir(path.dirname(path.join(root, relative)), { recursive: true });
        await fs.writeFile(path.join(root, relative), text);
    }
    return root;
}

test('files written by ConfigManager replay cleanly', async () => {
    const root = await layout({
        'config/123/config.json': JSON.stringify({ guildName: 'A', blacklistedUsers: [] }, null, 2),
        'config/123/submissions/456/submission.json': JSON.stringify({ name: 'x', on_holded: false }, null, 2),
        'config/123/submissions/456/revisions/789.json': '{"id":"789"}',
        'config/123/archive/config.json': JSON.stringify({ postStyle: {} }, null, 2),
    });
    const { counts, findings } = await replay(root);
    assert.deepEqual(findings, []);
    assert.deepEqual(counts, { 'guild-config': 1, submission: 1, revision: 1, 'repository-config': 1, 'other-json': 0 });
});

test('unparsable files and files that would be rewritten are reported', async () => {
    const root = await layout({
        'config/123/config.json': '{"guildName":"A"}',
        'config/123/submissions/456/submission.json': '{ broken',
    });
    const problems = (await replay(root)).findings.map(finding => [finding.kind, finding.problem.split(' ')[0]]);
    assert.deepEqual(problems.sort(), [['guild-config', 'would'], ['submission', 'does']]);
});
