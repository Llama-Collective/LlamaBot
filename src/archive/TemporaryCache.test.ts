import assert from "node:assert/strict";
import { test } from "node:test";
import { TemporaryCache } from "./TemporaryCache.js";

test("a failed shared load is retried on the next access", async () => {
    let calls = 0;
    const cache = new TemporaryCache(60_000, async () => {
        if (++calls === 1) throw new Error("offline");
        return "available";
    });
    await Promise.all([assert.rejects(cache.get(), /offline/), assert.rejects(cache.get(), /offline/)]);
    assert.equal(calls, 1);
    assert.equal(await cache.get(), "available");
    assert.equal(calls, 2);
});

test("an explicit cache update wins over an earlier in-flight read", async () => {
    const first = Promise.withResolvers<string>();
    const cache = new TemporaryCache(60_000, () => first.promise);
    const reads = [cache.get(), cache.get()];
    cache.set("saved");
    first.resolve("old");
    assert.deepEqual(await Promise.all(reads), ["saved", "saved"]);
    assert.equal(await cache.get(), "saved");
});

test("clearing during a load shares the replacement with all readers", async () => {
    const first = Promise.withResolvers<string>();
    let calls = 0;
    const cache = new TemporaryCache(60_000, async () => ++calls === 1 ? first.promise : "fresh");
    const read = cache.get();
    cache.clear();
    assert.equal(await cache.get(), "fresh");
    first.resolve("old");
    assert.equal(await read, "fresh");
    assert.equal(calls, 2);
});
