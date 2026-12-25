import assert from 'node:assert/strict';
import { test } from 'node:test';
import { githubAuthConfig, githubBasicCredentials, githubRemoteUrl, redactSecrets, sanitizeCommitMessage } from './GitUtils.js';

test('a single-line commit message is cleaned as before', () => {
    assert.equal(sanitizeCommitMessage('Added entry "Bob\'s farm" (ABC001) to channel $x | y; z'), 'Added entry Bobs farm (ABC001) to channel x y z');
    assert.equal(sanitizeCommitMessage('  --force   push\tnow  '), 'force push now');
    assert.equal(sanitizeCommitMessage(''), 'Updated archive data');
    assert.equal(sanitizeCommitMessage('---'), 'Updated archive data');
    assert.equal(sanitizeCommitMessage(undefined), 'Updated archive data');
    assert.equal(sanitizeCommitMessage('x'.repeat(600)), 'x'.repeat(500));
});

test('line breaks are kept, other control characters are not', () => {
    assert.equal(
        sanitizeCommitMessage('Retracted entry A (ABC001) from channel C (ABC)\nReason: duplicate'),
        'Retracted entry A (ABC001) from channel C (ABC)\nReason: duplicate'
    );
    assert.equal(
        sanitizeCommitMessage('ABC001: Updated\r\n\r\n\r\nDetails\u0007 here  \n- item `one`\n\n'),
        'ABC001: Updated\n\nDetails here\n- item one'
    );
    assert.equal(sanitizeCommitMessage('\n\nSubject\nbody'), 'Subject\nbody');
    assert.ok(sanitizeCommitMessage('s\n' + 'b'.repeat(10000)).length <= 5000);
});

test('the remote URL carries no credentials and the token goes in a scoped header', () => {
    assert.equal(githubRemoteUrl('owner', 'repo'), 'https://github.com/owner/repo.git');
    assert.equal(githubBasicCredentials('tok'), Buffer.from('x-access-token:tok').toString('base64'));
    assert.equal(githubAuthConfig('tok'), `http.https://github.com/.extraheader=AUTHORIZATION: basic ${githubBasicCredentials('tok')}`);
});

test('credentials are redacted from error text', () => {
    const token = 'ghs_abcdefghijklmnopqrstuvwxyz0123';
    const header = githubBasicCredentials(token);
    const text = [
        `fatal: unable to access 'https://x-access-token:${token}@github.com/o/p.git/': 403`,
        `remote: https://someone:hunter2@example.com/x`,
        `-c http.https://github.com/.extraheader=AUTHORIZATION: basic ${header}`,
        `Authorization: Bearer abc.def`,
        `token ${token} leaked`,
    ].join('\n');
    const redacted = redactSecrets(text, [token, header]);
    assert.ok(!redacted.includes(token));
    assert.ok(!redacted.includes(header));
    assert.ok(!redacted.includes('hunter2'));
    assert.ok(!redacted.includes('abc.def'));
    assert.match(redacted, /https:\/\/x-access-token:\*\*\*@github\.com\/o\/p\.git/);
    assert.match(redacted, /AUTHORIZATION: basic \*\*\*/);
    // Without the secrets list, the patterns alone still catch the token forms.
    const patternsOnly = redactSecrets(text);
    assert.ok(!patternsOnly.includes(token));
    assert.ok(!patternsOnly.includes(header));
    assert.equal(redactSecrets('nothing secret here'), 'nothing secret here');
});
