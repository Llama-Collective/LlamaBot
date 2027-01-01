import test from "node:test";
import assert from "node:assert/strict";
import { asksVersions, findingLine, guideContext, keepFindings, MAX_FINDINGS, VERSION_QUESTION_ID, versionQuestion, type Finding } from "./PreReviewRules.js";
import type { GuideItem } from "../guides/GuideTypes.js";

function item(id: string, extra: Partial<GuideItem> = {}): GuideItem {
    return { id, kind: "check", text: `text ${id}`, strength: "should", scope: { category: "IS" }, rationale: "", evidence: [], status: "accepted", history: [{ at: 1, by: "500", action: "accepted" }], ...extra };
}

test("only accepted items of the category, and of its tags where an item names some, are given, with who accepted them", () => {
    const items = [
        item("a"),
        item("b", { status: "proposed" }),
        item("c", { scope: { category: "OT" } }),
        item("d", { scope: { category: "IS", tags: ["Compact"] } }),
        item("e", { scope: { category: "IS", tags: ["Tileable"] }, history: [{ at: 1, by: "agent", action: "proposed" }, { at: 2, by: "agent", action: "added" }] }),
    ];
    assert.deepEqual(guideContext(items, "IS", ["Compact"]).map(entry => entry.id), ["a", "d"]);
    assert.equal(guideContext(items, "IS", [])[0].line, "a (check, should; accepted by <@500>): text a");
});

test("the authors are asked which versions they tested only when the post claims a span", () => {
    assert.equal(asksVersions(null), false);
    assert.equal(asksVersions({ exact: "1.21", source: "versions" }), false);
    assert.equal(asksVersions({ tested: "26.4.1", source: "versions" }), false);
    assert.equal(asksVersions({ min: "1.17", source: "versions" }), true);
    assert.equal(asksVersions({ min: "1.17", max: "1.21", source: "versions" }), true);
    const question = versionQuestion("bot", "thread", { min: "1.17", source: "versions" }, 5);
    assert.deepEqual([question.id, question.addressedTo, question.kind, question.messageId], [VERSION_QUESTION_ID, "author", "question", "thread"]);
    assert.match(question.text, /works in 1\.17 and later\. Which versions did you test it in\? Crea tests Java 26\.4\.1 only\./);
});

test("shared guide checks reach uncategorized drafts while local, tagged and unapproved instructions stay restricted", () => {
    const checks = [
        item("all", { scope: { guild: true } }),
        item("tagged", { scope: { guild: true, tags: ["Tileable"] } }),
        item("local"), item("pending", { scope: { guild: true }, status: "proposed" }),
        item("bad", { scope: {} as GuideItem["scope"] }),
    ];
    const ids = (category?: string, tags: string[] = []) => guideContext(checks, category, tags).map(check => check.id);
    assert.deepEqual(ids(), ["all"]);
    assert.deepEqual(ids("IS"), ["all", "local"]);
    assert.deepEqual(ids("tg", ["Tileable"]), ["all", "tagged"]);
});

test("findings are kept short and unique, with known citations only; a duplicate must name its post", () => {
    const findings: Finding[] = [
        { kind: "missing", text: "say the throughput", cite: "a" },
        { kind: "missing", text: "Say the throughput", cite: null },
        { kind: "style", text: "use the archive's headings", cite: "made-up" },
        { kind: "duplicate", text: "looks like an earlier sorter", cite: "is012" },
        { kind: "duplicate", text: "looks like something", cite: null },
    ];
    assert.deepEqual(keepFindings(findings, new Set(["a"]), new Set(["IS012"])), [
        { kind: "missing", text: "say the throughput", cite: "a" },
        { kind: "style", text: "use the archive's headings", cite: null },
        { kind: "duplicate", text: "looks like an earlier sorter", cite: "is012" },
    ]);
    const many = Array.from({ length: 20 }, (_, i) => ({ kind: "missing" as const, text: `point ${i}`, cite: null }));
    assert.equal(keepFindings(many, new Set(), new Set()).length, MAX_FINDINGS);
    assert.equal(findingLine({ kind: "duplicate", text: "like IS012", cite: "IS012" }), "Similar: like IS012 · (IS012)");
    const similar: Finding = { kind: "duplicate", text: "Similar sorter", cite: "IS012" };
    assert.deepEqual(keepFindings([{ ...similar, cite: "g-guide" }, similar], new Set(["g-guide"]), new Set(["IS012"])), [similar]);
    assert.match(findingLine(similar, "https://discord.com/channels/g/p"), /\[IS012\]\(https:\/\/discord.com\/channels\/g\/p\)/);
});
