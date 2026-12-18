import assert from "node:assert/strict";
import { test } from "node:test";
import { chunkLines } from "../utils/StringUtils.js";
import { mergeForumTags } from "./ForumTags.js";

test("required tags come first, keeping the forum's own copy; the forum's other tags follow", () => {
    const required = [{ name: "New" }, { name: "Locked" }];
    const available = [{ name: "Custom", id: "1" }, { name: "Locked", id: "2" }];
    assert.deepEqual(mergeForumTags(required, available), [{ name: "New" }, { name: "Locked", id: "2" }, { name: "Custom", id: "1" }]);
    assert.deepEqual(mergeForumTags(required, []), required);
});

test("lines join into messages that stay within the limit", () => {
    assert.deepEqual(chunkLines(["aa", "bb", "cc"], 6), ["aa\nbb\n", "cc\n"]);
    assert.deepEqual(chunkLines([], 6), []);
    assert.deepEqual(chunkLines(["toolong"], 6), ["", "toolong\n"]);
});
