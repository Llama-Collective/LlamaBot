import "../testing/nativeStubs.js";
import assert from "node:assert/strict";
import { test } from "node:test";

const { withScenarioCleanup } = await import("./scenarioKit.js");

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
