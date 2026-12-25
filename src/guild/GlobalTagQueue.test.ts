import assert from "node:assert/strict";
import { test } from "node:test";
import type { GlobalTag } from "../archive/RepositoryConfigs.js";
import { GlobalTagQueue, type GlobalTagChanges } from "./GlobalTagQueue.js";

function queueOver(current: GlobalTag[]) {
    const applied: { working: GlobalTag[]; changes: GlobalTagChanges }[] = [];
    const queue = new GlobalTagQueue(() => current, async (working, changes) => { applied.push({ working, changes }); });
    return { queue, applied };
}

test("nothing queued: the snapshot is a copy of the archive's tags and applying does nothing", async () => {
    const current: GlobalTag[] = [{ name: "Untested", emoji: "⁉️" }];
    const { queue, applied } = queueOver(current);
    assert.equal(queue.hasPending(), false);
    const snapshot = queue.getSnapshot();
    assert.deepEqual(snapshot, current);
    assert.notEqual(snapshot, current);
    assert.equal(await queue.applyPending(), false);
    assert.deepEqual(applied, []);
});

test("a queue that changes nothing is emptied without applying", async () => {
    const { queue, applied } = queueOver([{ name: "Broken" }]);
    queue.begin();
    assert.equal(queue.hasPending(), true);
    assert.equal(await queue.applyPending(), false);
    assert.equal(queue.hasPending(), false);
    assert.deepEqual(applied, []);
});

test("renames trace back to the snapshot's name, and removals delete from forums only when asked", async () => {
    const { queue, applied } = queueOver([{ name: "A" }, { name: "B" }, { name: "C" }]);
    queue.edit("A", { name: "A2" });
    queue.edit("A2", { name: "A3" });
    queue.remove("B", true);
    queue.remove("C", false);
    queue.add({ name: "D" });
    assert.deepEqual(queue.getSnapshot(), [{ name: "A3" }, { name: "D" }]);

    assert.equal(await queue.applyPending(), true);
    assert.equal(queue.hasPending(), false);
    assert.equal(applied.length, 1);
    assert.deepEqual(applied[0].working, [{ name: "A3" }, { name: "D" }]);
    assert.deepEqual([...applied[0].changes.renamedFromMap], [["A3", "A"]]);
    assert.deepEqual([...applied[0].changes.deleteRemovedTagNames], ["B"]);
});

test("editing or removing a tag that is not queued throws", () => {
    const { queue } = queueOver([{ name: "A" }]);
    assert.throws(() => queue.edit("Z", { name: "Y" }), /Global tag "Z" not found in queue\./);
    assert.throws(() => queue.remove("Z", true), /Global tag "Z" not found in queue\./);
});
