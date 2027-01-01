import assert from 'node:assert/strict';
import { test } from 'node:test';
import { WorkQueue } from './WorkQueue.js';

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

test('work runs one piece at a time, in arrival order', async () => {
    const queue = new WorkQueue(), log: string[] = [];
    const piece = (name: string, ms: number) => queue.run(async () => { log.push(`${name} start`); await sleep(ms); log.push(`${name} end`); });
    await Promise.all([piece('a', 30), piece('b', 5), piece('c', 1)]);
    assert.deepEqual(log, ['a start', 'a end', 'b start', 'b end', 'c start', 'c end']);
});

test('a piece with a wait limit runs alongside slow earlier work once the limit passes', async () => {
    const queue = new WorkQueue(), log: string[] = [];
    const slow = queue.run(async () => { await sleep(80); log.push('slow'); });
    const hurried = queue.run(async () => { log.push('hurried'); }, 20);
    await Promise.all([slow, hurried]);
    assert.deepEqual(log, ['hurried', 'slow']);
});

test('later work still waits for both earlier pieces, including one that ran early', async () => {
    const queue = new WorkQueue(), log: string[] = [];
    const slow = queue.run(async () => { await sleep(60); log.push('slow'); });
    const hurried = queue.run(async () => { await sleep(80); log.push('hurried'); }, 10);
    const last = queue.run(async () => { log.push('last'); });
    await Promise.all([slow, hurried, last]);
    assert.deepEqual(log, ['slow', 'hurried', 'last']);
});

test('a failing piece does not block the queue, and inFlight counts waiting and running work', async () => {
    const queue = new WorkQueue();
    const failing = queue.run(async () => { await sleep(10); throw new Error('boom'); });
    const next = queue.run(async () => 'ok');
    assert.equal(queue.inFlight, 2);
    await assert.rejects(failing, /boom/);
    assert.equal(await next, 'ok');
    assert.equal(queue.inFlight, 0);
});
