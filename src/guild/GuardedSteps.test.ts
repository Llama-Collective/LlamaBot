import assert from "node:assert/strict";
import { test } from "node:test";
import { runGuardedSteps } from "./GuardedSteps.js";

test("runs every step in order, awaiting each, and reports a failing step by name without stopping", async () => {
    const ran: string[] = [];
    const errors: [string, unknown][] = [];
    const boom = new Error("boom");
    await runGuardedSteps([
        ["first", async () => { await Promise.resolve(); ran.push("first"); }],
        ["second", () => { throw boom; }],
        ["third", async () => { throw "rejected"; }],
        ["fourth", () => { ran.push("fourth"); }],
    ], (name, error) => errors.push([name, error]));
    assert.deepEqual(ran, ["first", "fourth"]);
    assert.deepEqual(errors, [["second", boom], ["third", "rejected"]]);
});
