import assert from "node:assert/strict";
import { test } from "node:test";
import { escapeCsv, toCsv } from "./Csv.js";

test("fields are quoted with quotes doubled; the header is written as given", () => {
    assert.equal(escapeCsv('say "hi"'), '"say ""hi"""');
    assert.equal(toCsv("A,B", [["x", "y,z"], ["", "q"]]), 'A,B\n"x","y,z"\n"","q"');
    assert.equal(toCsv("A,B", []), "A,B");
});
