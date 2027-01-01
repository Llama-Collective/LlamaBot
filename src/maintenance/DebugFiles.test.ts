import assert from "node:assert/strict";
import { test } from "node:test";
import { formatDebugSize, isLikelyImage } from "./DebugFiles.js";

test("sizes in MB from 1 MB, else KB; unknown when missing", () => {
    assert.equal(formatDebugSize(undefined), "Unknown");
    assert.equal(formatDebugSize(null), "Unknown");
    assert.equal(formatDebugSize(0), "0.0 KB");
    assert.equal(formatDebugSize(1536), "1.5 KB");
    assert.equal(formatDebugSize(3 * 1024 * 1024), "3.00 MB");
});

test("images are recognised by content type or extension", () => {
    assert.equal(isLikelyImage("shot.PNG", null), true);
    assert.equal(isLikelyImage("file.bin", "image/webp"), true);
    assert.equal(isLikelyImage("world.zip", "application/zip"), false);
    assert.equal(isLikelyImage(null, null), false);
});
