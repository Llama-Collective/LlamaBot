import assert from "node:assert/strict";
import test from "node:test";
import { addedSentence, draftChanges, reviewSummary } from "./DraftSummary.js";

const first = "A lever switches the adjacent lamp.";
const fact = "The lamp turns off when the lever is released.";
const changes = draftChanges({ description: first }, { description: first + " " + fact });

test("comparison contains changed fields only and gives an immediate concrete fallback", () => {
    assert.equal(addedSentence(changes), "added “The lamp turns off when the lever is released”");
    assert.equal(
        reviewSummary("Clarified that the lamp turns off when the lever is released.", changes),
        "clarified that the lamp turns off when the lever is released"
    );
    const delta = draftChanges(
        { authors: "untouched", timing: "Resets in 4 ticks." },
        { authors: "untouched", timing: "Resets in 6 ticks." }
    );
    assert.equal(addedSentence(delta), undefined);
    assert.deepEqual(delta.sections, [{ section: "timing", before: "Resets in 4 ticks.", after: "Resets in 6 ticks." }]);
    assert.equal(
        reviewSummary("corrected the reset delay from 4 to 6 ticks", delta),
        "corrected the reset delay from 4 to 6 ticks"
    );
    assert.equal(reviewSummary("changed the reset delay to 7 ticks", delta), undefined);
});

test("new information is distinguished from additions to the build without changing corrections or other languages", () => {
    const detail = "two stone blocks support the lever and lamp";
    const delta = draftChanges({ description: first }, { description: first + " Two stone blocks support the lever and lamp." });
    assert.equal(reviewSummary("Added that " + detail + ".", delta), "added info that " + detail);
    assert.equal(reviewSummary("added info that " + detail, delta), "added info that " + detail);
    assert.equal(reviewSummary("clarified that " + detail, delta), "clarified that " + detail);
    const spanish = draftChanges({}, { description: "La palanca controla la lámpara." });
    assert.equal(
        reviewSummary("añadió que la palanca controla la lámpara", spanish),
        "añadió que la palanca controla la lámpara"
    );
    assert.equal(reviewSummary("added that " + detail + " " + "word ".repeat(8), delta), undefined);
});

test("long sections and lists preserve the actual change and remove signed URLs and Discord mentions", () => {
    const prefix = "Long text 🦙".repeat(2000),
        suffix = " unchanged ".repeat(1000);
    const delta = draftChanges(
        { a: [prefix + " 42" + suffix], b: "<@456> https://cdn.discordapp.com/attachments/123/456/upload?hm=secret" },
        { a: [prefix + " 67" + suffix], b: "<@&888> two", c: "third", d: "fourth", e: "fifth" }
    );
    assert.equal(delta.sections.length, 4);
    assert.equal(delta.omitted, 1);
    assert.match(delta.sections[0].before, /42/);
    assert.match(delta.sections[0].after, /67/);
    assert.ok(JSON.stringify(delta).length < 6500);
    assert.doesNotMatch(JSON.stringify(delta), /secret|<@|�/);
    assert.ok(delta.sections.every((s) => s.before.isWellFormed() && s.after.isWellFormed()));
});

test("generic, misleading or unusable public summaries fall back to the saved notice", () => {
    for (const bad of [
        "",
        "edited the draft’s description",
        "rewrote the instructions",
        "clarified the lamp at @everyone",
        "verified the lamp passed a test",
        "changed the lamp delay to 8 ticks",
        "lamp at discord.gg/room",
        "lamp\nsecond line",
        "lamp " + "word ".repeat(19),
        "lamp " + "a".repeat(120),
        "added https://example.com/abc",
        "changed the value <@987>",
        "updated the lamp `code`",
        "moved the output to the chest",
    ]) {
        assert.equal(reviewSummary(bad, changes), undefined, bad);
    }
});
