import assert from "node:assert/strict";
import { test } from "node:test";
import { formatAccountAge } from "./AccountAge.js";

test("account ages in whole hours under a day, else whole days", () => {
    const hour = 60 * 60 * 1000;
    assert.equal(formatAccountAge(0), "0 hours");
    assert.equal(formatAccountAge(hour), "1 hour");
    assert.equal(formatAccountAge(23.9 * hour), "23 hours");
    assert.equal(formatAccountAge(24 * hour), "1 day");
    assert.equal(formatAccountAge(49 * hour), "2 days");
});
