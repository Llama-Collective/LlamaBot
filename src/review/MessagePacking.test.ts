import assert from "node:assert/strict";
import { test } from "node:test";
import { embedChars, packBySize } from "./MessagePacking.js";

test("an embed's counted characters are its title, text, footer, author and fields", () => {
    assert.equal(embedChars({}), 0);
    assert.equal(embedChars({ title: "abc", description: "defg", footer: { text: "hi" }, author: { name: "x" }, fields: [{ name: "n", value: "vv" }] }), 3 + 4 + 2 + 1 + 3);
});

test("embeds are grouped by at most 6,000 characters per message", () => {
    assert.deepEqual(packBySize([4100, 4100, 1000, 800]), [[0], [1, 2, 3]]);
    assert.deepEqual(packBySize([3000, 3000, 1]), [[0, 1], [2]]);
});

test("at most ten embeds per message", () => {
    const groups = packBySize(new Array(23).fill(10));
    assert.deepEqual(groups.map(group => group.length), [10, 10, 3]);
    assert.deepEqual(groups.flat(), Array.from({ length: 23 }, (_, i) => i));
});

test("an embed over the limit gets a message of its own, and nothing gives no groups", () => {
    assert.deepEqual(packBySize([7000, 10]), [[0], [1]]);
    assert.deepEqual(packBySize([]), []);
});
