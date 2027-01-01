import "../testing/nativeStubs.js";
import assert from "node:assert/strict";
import { test } from "node:test";

const { assertDemoArchive, TEST_GUILD, withScenarioCleanup } = await import("./scenarioKit.js");

test("live scenarios require both the staging guild and its exact GitHub archive", () => {
    const demo = "https://github.com/Llama-Collective/demo-archive";
    for (const url of [demo, demo + ".git", demo + "/"]) assert.doesNotThrow(() => assertDemoArchive(TEST_GUILD, url));
    assert.throws(() => assertDemoArchive("other", demo), /demo archive/);
    for (const url of [demo + "-old", demo + "/issue", demo.replace("demo-archive", "other"), demo.replace("github.com", "example.org")]) {
        assert.throws(() => assertDemoArchive(TEST_GUILD, url), /demo archive/);
    }
});

test("a scenario reports its original failure and a cleanup refusal, in order", async () => {
    const events: string[] = [];
    const failure = new Error("check failed");
    const refusal = new Error("unrelated post");
    const check = async () => { events.push("check"); throw failure; };
    const cleanup = async () => { events.push("cleanup"); throw refusal; };
    await assert.rejects(withScenarioCleanup(check, cleanup), error => {
        assert.ok(error instanceof AggregateError);
        assert.deepEqual(error.errors, [failure, refusal]);
        return true;
    });
    assert.deepEqual(events, ["check", "cleanup"]);
    await assert.rejects(withScenarioCleanup(check, async () => {}), error => error === failure);
    await assert.rejects(withScenarioCleanup(async () => {}, cleanup), error => error === refusal);
});
