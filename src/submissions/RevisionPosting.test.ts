import assert from "node:assert/strict";
import { test } from "node:test";
import "../testing/nativeStubs.js";

const { describeChange, mergeRevisionLine, REVISION_LINE_MERGE_MS, revisionLineText } = await import("./RevisionPosting.js");

test("a quick automatic correction edits its parent's line without misattributing either revision", () => {
    const previous = { messageId: "line", by: "author", revisionIds: ["a", "b"], at: 100, text: "before" };
    const fix = { id: "c", parentRevision: "b", source: "trivial" as const, summary: "typo and formatting fixes" };
    const line = mergeRevisionLine(previous, fix, 2, 4, 200, "explained overflow");
    assert.ok(line);
    assert.equal(line.messageId, previous.messageId);
    assert.deepEqual(line.revisionIds, ["a", "b", "c"]);
    assert.match(line.text, /revs 2–4 · <@author> · explained overflow · .*LlamaBot/);
    assert.deepEqual(previous.revisionIds, ["a", "b"]);
    const next = { id: "d", by: "author", parentRevision: "c", summary: "updated build" };
    assert.match(mergeRevisionLine(line, next, 2, 5, 300)?.text ?? "", /revs 2–5 · <@author> · updated build · .*LlamaBot/);
    assert.equal(mergeRevisionLine(line, { ...next, by: "someone else" }, 2, 5, 300), null);
    assert.equal(mergeRevisionLine(previous, { ...fix, parentRevision: "another" }, 2, 4, 200), null);
    assert.equal(mergeRevisionLine(previous, fix, 2, 4, previous.at + REVISION_LINE_MERGE_MS), null);
});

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
