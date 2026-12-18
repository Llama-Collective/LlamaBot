import assert from "node:assert/strict";
import { test } from "node:test";
import "../testing/nativeStubs.js";

const { describeChange, revisionLineText } = await import("./RevisionPosting.js");

test("the line names the revisions, who made them and what changed, without pinging", () => {
    assert.equal(revisionLineText(4, 4, "400000000000000001", "clarified the input side"), "-# rev 4 · <@400000000000000001> · clarified the input side");
    assert.equal(revisionLineText(3, 5, "400000000000000001", "x"), "-# revs 3–5 · <@400000000000000001> · x");
    assert.equal(revisionLineText(1, 1, null, "first draft"), "-# rev 1 · LlamaBot · first draft");
});

test("a summary made from the sections that changed", () => {
    assert.equal(describeChange(null, { description: "a" }), "first draft");
    assert.equal(describeChange({ description: "a", rates: "1" }, { description: "b", rates: "1", "setup-guide": "x" }), "edited description; added setup guide");
    assert.equal(describeChange({ a: "1", b: "1", c: "1", d: "1" }, { a: "2", b: "2", c: "2", d: "2" }), "edited a, b, c and 1 more");
    assert.equal(describeChange({ a: ["x"] }, { a: ["x"] }), "no text changes");
});
