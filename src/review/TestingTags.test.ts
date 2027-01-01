import assert from "node:assert/strict";
import test from "node:test";
import { testingTagSuggestion, type TestReport } from "./TestingTags.js";

const report: TestReport = { outcome: "working", messageId: "7", quote: "I tested all four rotations." };
const source = { id: "7", content: report.quote, url: "https://discord.com/channels/1/2/7" };

test("a testing suggestion needs real evidence and an available change of status", () => {
    const suggestion = testingTagSuggestion(report, source, "3", ["Untested", "Compact"], ["Tested & Functional"]);
    assert.deepEqual(suggestion?.payload, { tag: "Tested & Functional", remove: "Untested", revisionId: "3", fromMessageId: "7" });
    assert.ok(suggestion?.evidence.includes(source.url));
    assert.equal(testingTagSuggestion({ ...report, quote: "An unsupported test result" }, source, "3", [], ["Functional"]), null);
    assert.equal(testingTagSuggestion(report, source, "3", [], ["Broken"]), null);
    assert.equal(testingTagSuggestion(report, source, "3", ["Functional"], ["Tested & Functional"]), null);
    assert.equal(testingTagSuggestion(report, source, "3", ["a", "b", "c", "d", "e"], ["Functional"]), null);
});
