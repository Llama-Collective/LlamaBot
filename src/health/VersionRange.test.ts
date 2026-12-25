import assert from "node:assert/strict";
import { test } from "node:test";
import { compareVersions, covers, entryVersionRange, parseVersionRange } from "./VersionRange.js";

test("the forms archives use parse, and ambiguous ones do not", () => {
    const parse = (text: string) => parseVersionRange(text, "compatibility");
    assert.deepEqual(parse("1.21+"), { min: "1.21", source: "compatibility" });
    assert.deepEqual(parse("- 1.17+"), { min: "1.17", source: "compatibility" });
    assert.deepEqual(parse("[1.21+]"), { min: "1.21", source: "compatibility" });
    assert.deepEqual(parse("Minecraft 1.16+"), { min: "1.16", source: "compatibility" });
    assert.deepEqual(parse("1.21.11+"), { min: "1.21.11", source: "compatibility" });
    assert.deepEqual(parse("1.21.4-1.21.9"), { min: "1.21.4", max: "1.21.9", source: "compatibility" });
    assert.deepEqual(parse("1.19"), { exact: "1.19", source: "compatibility" });
    assert.deepEqual(parse("Tested in 1.21.11"), { tested: "1.21.11", source: "compatibility" });
    assert.deepEqual(parse("Designed in 26.3"), { tested: "26.3", source: "compatibility" });
    assert.deepEqual(parse("Compatible with Minecraft Java Edition versions 1.11 and later"), { min: "1.11", source: "compatibility" });
    assert.deepEqual(parse("1.19+, might be lower"), { min: "1.19", source: "compatibility" });
    assert.equal(parse("Broken in 1.21+ due to item movement changes."), null);
    assert.equal(parse("Versions with the comparator on the piston are 1.16+, others 1.17+"), null);
    assert.equal(parse("1.19+ only. Before 1.19 items output from dropper could have backward"), null);
    assert.equal(parse(""), null);
    assert.equal(parse("1.21 Crafters"), null);
});

test("versions compare by number, and the year-numbered ones come after 1.x", () => {
    assert.ok(compareVersions("1.21.4", "1.21.10") < 0);
    assert.equal(compareVersions("1.21", "1.21.0"), 0);
    assert.ok(compareVersions("26.4.1", "1.21.11") > 0);
    assert.equal(covers({ min: "1.17", source: "x" }, "26.4.1"), true);
    assert.equal(covers({ min: "1.21.4", max: "1.21.9", source: "x" }, "26.4.1"), false);
    assert.equal(covers({ tested: "26.3", source: "x" }, "26.4.1"), null);
});

test("an entry's range comes from its versions section first, else compatibility, and lists are read", () => {
    assert.deepEqual(entryVersionRange({ versions: ["1.21.4-1.21.9"], compatibility: "1.17+" }), { min: "1.21.4", max: "1.21.9", source: "versions" });
    assert.deepEqual(entryVersionRange({ versions: "unclear", compatibility: "1.17+" }), { min: "1.17", source: "compatibility" });
    assert.equal(entryVersionRange({ description: "1.21+" }), null);
});
