import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Lock } from './Lock.js';

const tick = () => new Promise<void>(resolve => setImmediate(resolve));

test('runExclusive admits one holder at a time, in FIFO order', async () => {
    const lock = new Lock();
    const events: string[] = [];
    let inside = 0;
    const job = (name: string) => lock.runExclusive(async () => {
        inside++;
        assert.equal(inside, 1);
        events.push(`start ${name}`);
        await tick();
        events.push(`end ${name}`);
        inside--;
        return name;
    });
    const results = await Promise.all([job('a'), job('b'), job('c')]);
    assert.deepEqual(results, ['a', 'b', 'c']);
    assert.deepEqual(events, ['start a', 'end a', 'start b', 'end b', 'start c', 'end c']);
    assert.equal(lock.isLocked(), false);
});

test('runExclusive releases the lock when the work throws', async () => {
    const lock = new Lock();
    await assert.rejects(lock.runExclusive(async () => { throw new Error('boom'); }), /boom/);
    assert.equal(lock.isLocked(), false);
    assert.equal(await lock.runExclusive(async () => 'next'), 'next');
});

test('a second release is ignored and logged, and never admits two holders', async (t) => {
    const errors: unknown[] = [];
    t.mock.method(console, 'error', (...args: unknown[]) => { errors.push(args[0]); });
    const lock = new Lock('test lock');
    const release = await lock.acquire();
    const secondHolder = lock.acquire();
    const thirdHolder = lock.acquire();
    release();
    release();
    assert.equal(errors.length, 1);
    assert.match(String(errors[0]), /test lock: released twice/);

    const releaseSecond = await secondHolder;
    let thirdAdmitted = false;
    void thirdHolder.then(() => { thirdAdmitted = true; });
    await tick();
    assert.equal(thirdAdmitted, false, 'the double release must not let the third waiter in');
    releaseSecond();
    (await thirdHolder)();
    assert.equal(lock.isLocked(), false);
});

test('assertHeld passes only inside runExclusive, and not in work left running after it', async () => {
    const lock = new Lock('repo lock');
    assert.throws(() => lock.assertHeld('outside'), /outside must run while holding the repo lock/);

    let leftRunning: Promise<void> | undefined;
    let continueLeftRunning!: () => void;
    const gate = new Promise<void>(resolve => { continueLeftRunning = resolve; });
    await lock.runExclusive(async () => {
        lock.assertHeld('inside');
        await tick();
        lock.assertHeld('inside after an await');
        leftRunning = (async () => {
            await gate;
            lock.assertHeld('after the holder finished');
        })();
    });
    continueLeftRunning();
    await assert.rejects(leftRunning!, /after the holder finished must run while holding/);
});

test('assertHeld fails for work that waits on a lock someone else holds', async () => {
    const lock = new Lock();
    let releaseOther!: () => void;
    const otherHolds = new Promise<void>(resolve => { releaseOther = resolve; });
    const other = lock.runExclusive(() => otherHolds);
    assert.equal(lock.isLocked(), true);
    assert.equal(lock.isHeldByCurrentContext(), false);
    assert.throws(() => lock.assertHeld('bystander'));
    releaseOther();
    await other;
});
