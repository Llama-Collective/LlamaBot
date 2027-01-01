import assert from "node:assert/strict";
import { test } from "node:test";
import { diffBlock, diffCounts, escapeCodeBlock, formatDiff, lineDiff } from "./TextDiff.js";

test("identical texts have no changes and no block", () => {
    const text = "## Description\nA sorter.\n\n## Features\n- fast";
    assert.ok(lineDiff(text, text).every(line => line.op === "same"));
    assert.equal(formatDiff(lineDiff(text, text), 1000), "");
    assert.equal(diffBlock(text, text, 1000), null);
});

test("a changed line shows as removed then added, the rest kept", () => {
    const lines = lineDiff("a\nb\nc", "a\nB\nc");
    assert.deepEqual(lines, [
        { op: "same", text: "a" },
        { op: "remove", text: "b" },
        { op: "add", text: "B" },
        { op: "same", text: "c" },
    ]);
    assert.deepEqual(diffCounts(lines), { added: 1, removed: 1 });
});

test("insertions and deletions in the middle keep the common lines (longest common subsequence)", () => {
    const lines = lineDiff("1\n2\n3\n4\n5", "1\n3\nx\n4\n5\n6");
    assert.deepEqual(lines.map(line => `${line.op[0]}${line.text}`), ["s1", "r2", "s3", "ax", "s4", "s5", "a6"]);
});

test("empty texts: everything added or everything removed", () => {
    assert.deepEqual(lineDiff("", "a\nb"), [{ op: "add", text: "a" }, { op: "add", text: "b" }]);
    assert.deepEqual(lineDiff("a", ""), [{ op: "remove", text: "a" }]);
    assert.deepEqual(lineDiff("", ""), []);
});

test("Windows line ends compare equal to Unix ones", () => {
    assert.ok(lineDiff("a\r\nb", "a\nb").every(line => line.op === "same"));
});

test("unchanged stretches outside the context are folded", () => {
    const before = Array.from({ length: 20 }, (_, i) => `line ${i}`).join("\n");
    const after = before.replace("line 10", "line ten");
    const text = formatDiff(lineDiff(before, after), 10_000, 2);
    assert.equal(text, [
        "@@ 8 unchanged lines @@",
        "  line 8",
        "  line 9",
        "- line 10",
        "+ line ten",
        "  line 11",
        "  line 12",
        "@@ 7 unchanged lines @@",
    ].join("\n"));
});

test("a diff past the limit is cut at a line and says how much is left out", () => {
    const before = Array.from({ length: 200 }, (_, i) => `old ${i}`).join("\n");
    const after = Array.from({ length: 200 }, (_, i) => `new ${i}`).join("\n");
    const text = formatDiff(lineDiff(before, after), 500);
    assert.ok(text.length <= 500, `${text.length}`);
    assert.match(text, /\n… \d+ more lines not shown$/);
    const shown = text.split("\n").length - 1;
    const left = Number(/… (\d+) more/.exec(text)![1]);
    assert.equal(shown + left, 400);
});

test("the block is fenced as diff, fits its limit and cannot be closed by the text", () => {
    const block = diffBlock("x", "```js\ncode\n```", 300)!;
    assert.ok(block.startsWith("```diff\n") && block.endsWith("\n```"));
    assert.ok(block.length <= 300);
    assert.equal(block.slice(8, -4).includes("```"), false);
    assert.equal(escapeCodeBlock("a```b"), "a`\u200b`\u200b`b");
    const long = diffBlock("a", "b".repeat(5000), 1000)!;
    assert.ok(long.length <= 1000);
});

test("very long lines are cut when shown", () => {
    const text = formatDiff(lineDiff("", "y".repeat(2000)), 5000);
    assert.ok(text.length < 700);
    assert.ok(text.endsWith("…"));
});
