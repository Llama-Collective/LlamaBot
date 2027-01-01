import "../testing/nativeStubs.js";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { fakeGuild } from "../testing/FakeGuild.js";
import { SubmissionConfigs as C } from "./SubmissionConfigs.js";

const { SubmissionsManager } = await import("./SubmissionsManager.js");
const { Submission } = await import("./Submission.js");

async function fixture(t: TestContext) {
    const dir = await fs.mkdtemp(path.resolve(".test-submissions-"));
    t.after(() => fs.rm(dir, { recursive: true, force: true }));
    const manager = new SubmissionsManager(fakeGuild(), dir);
    const seed = async (id: string) => {
        await fs.mkdir(path.join(dir, id));
        await fs.writeFile(path.join(dir, id, "submission.json"), JSON.stringify({ name: id }, null, 2));
    };
    return { manager, seed, dir };
}

test("simultaneous requests for an existing thread share one submission and work queue", async t => {
    const { manager, seed } = await fixture(t);
    await seed("1");
    const loads = t.mock.method(Submission.prototype, "load");
    const requests = await Promise.all(Array.from({ length: 8 }, () => manager.getSubmission("1")));
    assert.equal(loads.mock.callCount(), 1);
    assert.ok(requests.every(sub => sub && sub === manager.cachedSubmission("1")));
});

test("a new submission is created once even when a whole batch arrives together", async t => {
    const { manager } = await fixture(t);
    const requests = await Promise.all(Array.from({ length: 8 }, () => manager.getOrMakeSubmission("2")));
    assert.equal(requests.filter(item => item.created).length, 1);
    assert.ok(requests.every(item => item.submission === manager.cachedSubmission("2")));
});

test("loading past the cache limit cannot discard the submission being requested", async t => {
    const { manager, seed } = await fixture(t);
    for (let i = 0; i < 10; i++) {
        const sub = await manager.makeSubmission(String(i));
        sub.getConfigManager().setConfig(C.NAME, "pending");
    }
    await seed("10");
    const loaded = await manager.getOrMakeSubmission("10");
    assert.equal(loaded.created, false);
    assert.equal(loaded.submission.getConfigManager().getConfig(C.NAME), "10");
    assert.equal(manager.cachedSubmission("10"), loaded.submission);
});

test("failed reads release the pending request without initializing over the saved submission", async t => {
    const { manager, seed } = await fixture(t);
    await seed("3");
    const broken = t.mock.method(Submission.prototype, "load", async () => { throw new Error("read failed"); });
    await assert.rejects(manager.getOrMakeSubmission("3"), /read failed/);
    broken.mock.restore();
    const { submission, created } = await manager.getOrMakeSubmission("3");
    assert.equal(created, false);
    assert.equal(submission.getConfigManager().getConfig(C.NAME), "3");
});

test("deleting a thread waits for the in-flight save and prevents reloading its draft during cleanup", async t => {
    const { manager, seed, dir } = await fixture(t);
    await seed("4");
    const sub = (await manager.getSubmission("4"))!;
    sub.getConfigManager().setConfig(C.NAME, "changed");
    const save = sub.save(true);
    assert.equal(sub.canDiscard(), false);
    await manager.threadDeleted("4");
    await save;
    assert.equal(await manager.getSubmission("4"), null);
    await assert.rejects(manager.getOrMakeSubmission("4"), /deleted/);
    await manager.purgeOldSubmissions();
    await assert.rejects(fs.access(path.join(dir, "4", "submission.json")), { code: "ENOENT" });
    assert.ok(sub.isDiscarded());
});
