import assert from "node:assert/strict";
import { test } from "node:test";
import { SubmissionStatus } from "../submissions/SubmissionStatus.js";
import { actionLineText, actionState, assignmentText, directText, statusTell, type StatusChange } from "./StatusNotices.js";

test("needs endorsement tells nobody; ready, hold, rejected and retracted tell the owner", () => {
    assert.equal(statusTell("need_endorsement", "Sorter", ""), null);
    const told: StatusChange[] = ["ready", "hold", "rejected", "retracted"];
    for (const change of told) assert.equal(statusTell(change, "Sorter", "x")?.to, "owner", change);
});

test("ready says what to press; the others carry the reason, or say there was none", () => {
    assert.equal(statusTell("ready", "Sorter", "")?.text, "**Sorter** is ready to publish: press Publish in the panel.");
    assert.equal(statusTell("ready", "Sorter", "")?.state, "ready");
    assert.match(statusTell("hold", "Sorter", "waiting for a fix")?.text ?? "", /on hold.*Reason: waiting for a fix$/);
    assert.match(statusTell("rejected", "Sorter", "")?.text ?? "", /rejected\. Reason: No reason provided\.$/);
    assert.equal(statusTell("retracted", "Sorter", "dupe")?.state, "retracted");
});

test("names and reasons are shown as plain text", () => {
    assert.equal(statusTell("rejected", "*bold*", "__x__")?.text, "**\\*bold\\*** was rejected. Reason: \\_\\_x\\_\\_");
    assert.equal(statusTell("ready", "", "")?.text, "**Your submission** is ready to publish: press Publish in the panel.");
    assert.equal(assignmentText("a_b"), "You were assigned to review **a\\_b**.");
});

test("the state of a submission for action lines: a hold outranks every live status", () => {
    assert.equal(actionState(SubmissionStatus.NEW, false), "review");
    assert.equal(actionState(SubmissionStatus.NEED_ENDORSEMENT, false), "review");
    assert.equal(actionState(SubmissionStatus.WAITING, false), "ready");
    assert.equal(actionState(SubmissionStatus.WAITING, true), "hold");
    assert.equal(actionState(SubmissionStatus.ACCEPTED, false), "accepted");
    assert.equal(actionState(SubmissionStatus.ACCEPTED, true), "hold");
    assert.equal(actionState(SubmissionStatus.REJECTED, true), "rejected");
    assert.equal(actionState(SubmissionStatus.RETRACTED, true), "retracted");
});

test("the thread line names the person; the DM carries the thread's link", () => {
    assert.equal(actionLineText("400000000000000001", "x"), "<@400000000000000001> x");
    assert.equal(directText("x", "https://discord.com/channels/1/2"), "x\nhttps://discord.com/channels/1/2");
});
