import assert from "node:assert/strict";
import { test } from "node:test";
import { formatRelativeTime, parseThanksLlmResponse, saysThanks, truncateContentForLLM } from "./ThanksText.js";

test("thanks words count anywhere except right after 'no'", () => {
    assert.equal(saysThanks("Thanks!"), true);
    assert.equal(saysThanks("ok ty"), true);
    assert.equal(saysThanks("THANK you so much"), true);
    assert.equal(saysThanks("no thanks"), false);
    assert.equal(saysThanks("no, thanks"), false);
    assert.equal(saysThanks("thanksgiving dinner"), false);
    assert.equal(saysThanks("hello there"), false);
});

test("content longer than the limit is cut and marked", () => {
    assert.equal(truncateContentForLLM("abc", 3), "abc");
    assert.equal(truncateContentForLLM("abcd", 3), "abc... (truncated)");
    assert.equal(truncateContentForLLM("x".repeat(400)), "x".repeat(400));
});

test("relative times in seconds, minutes, hours and days, never negative", () => {
    const now = 1_000_000_000;
    assert.equal(formatRelativeTime(now + 5000, now), "0s ago");
    assert.equal(formatRelativeTime(now - 59_999, now), "59s ago");
    assert.equal(formatRelativeTime(now - 60_000, now), "1m ago");
    assert.equal(formatRelativeTime(now - 3_600_000, now), "1h ago");
    assert.equal(formatRelativeTime(now - 2 * 86_400_000, now), "2d ago");
});

test("the answer's JSON is read from a fence or from the bare text", () => {
    assert.deepEqual(parseThanksLlmResponse('```json\n{"thanked_user_id": "1", "reason": "helped"}\n```'), { thanked_user_id: "1", reason: "helped" });
    assert.deepEqual(parseThanksLlmResponse('Sure: {"thanked_user_id": null} done'), { thanked_user_id: null });
    assert.equal(parseThanksLlmResponse("no json here"), null);
});
