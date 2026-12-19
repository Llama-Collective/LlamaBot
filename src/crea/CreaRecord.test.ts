import assert from "node:assert/strict";
import { test } from "node:test";
import "../testing/nativeStubs.js";

const { findingEmbed, recordLink, recordStateOf, sameRecordState } = await import("./CreaRecord.js");
const { testingField } = await import("./TestingField.js");

const ID = "AAAAAAAAAAAAAAAAAAAAAA";

test("a record answer is read only when it has an unlisted id and whole counts", () => {
    assert.deepEqual(recordStateOf({ recordId: ID, summary: { people: 2, conversations: 3, lastActivity: 1797580000000 } }),
        { id: ID, people: 2, conversations: 3, lastActivity: 1797580000000 });
    assert.deepEqual(recordStateOf({ recordId: ID, summary: { people: 0, conversations: 0, lastActivity: null } }),
        { id: ID, people: 0, conversations: 0, lastActivity: null });
    for (const answer of [null, { ok: true }, { recordId: "short", summary: { people: 1, conversations: 0, lastActivity: null } },
        { recordId: ID, summary: { people: 1.5, conversations: 0, lastActivity: null } }, { recordId: ID, summary: { people: 1, conversations: "2", lastActivity: null } },
        { recordId: ID, summary: { people: 1, conversations: 2, lastActivity: "now" } }, { recordId: ID }]) {
        assert.equal(recordStateOf(answer), null, JSON.stringify(answer));
    }
});

test("the panel changes only when what it shows changes", () => {
    const state = { id: ID, people: 1, conversations: 1, lastActivity: 5 };
    assert.equal(sameRecordState(state, { ...state }), true);
    assert.equal(sameRecordState(null, null), true);
    assert.equal(sameRecordState(state, null), false);
    assert.equal(sameRecordState(state, { ...state, conversations: 2 }), false);
    assert.equal(sameRecordState(state, { ...state, lastActivity: 6 }), false);
});

test("the Tests button opens the record page with its id in the query", () => {
    assert.match(recordLink(ID), new RegExp(`/record/\\?r=${ID}$`));
    assert.doesNotMatch(recordLink(ID), /\/\/record/);
});

const check = { tried: "Released the lever.", observed: "The lamp went dark on tick 19.", next: "Check the other side.",
    at: 1797580000000, tester: "Ava", revision: "1500000000000000002", conversation: "abc_c-123" };
const summary = { people: 2, conversations: 1, timelines: 3, lastActivity: check.at };

test("the current test shows what was tried, observed and left to check with the exact conversation and time", () => {
    const state = recordStateOf({ recordId: ID, summary: { ...summary, latest: { ...check, private: "ignored" } } })!;
    assert.deepEqual(state.latest, check);
    assert.ok(!sameRecordState(state, { ...state, latest: undefined }));
    assert.ok(!sameRecordState(state, { ...state, timelines: 4 }));
    const field = testingField(state, state.latest, check.revision, 1400)!;
    assert.equal(field.name, "Crea testing · Unrated");
    assert.match(field.value, /Tried.*lever[\s\S]*Observed.*tick 19/);
    assert.ok(field.value.includes(`?r=${ID}&c=abc_c-123&t=${check.at}`));
    assert.match(field.value, /Ava.*<t:1797580000:R>/);
    assert.match(testingField(state, state.latest, "other", 1300)!.name, /Earlier draft/);
    assert.match(testingField(state, state.latest, undefined, 1300)!.name, /Earlier draft/);
});

test("findings carry their measured outcome into both the checklist and styled announcement", () => {
    const colors = new Set<number>();
    for (const outcome of ["pass", "fail", "mixed"] as const) {
        const state = recordStateOf({ recordId: ID, summary: { ...summary, latest: { ...check, next: undefined, outcome } } })!;
        assert.equal(state.latest?.outcome, outcome);
        const title = outcome[0].toUpperCase() + outcome.slice(1);
        assert.equal(testingField(state, state.latest, check.revision, 1400)!.name, `Crea testing · ${title}`);
        const embed = findingEmbed(state, state.latest!, "different").toJSON();
        assert.equal(embed.title, `Crea finding · ${title}`);
        assert.match(embed.description!, /Ava · Earlier draft/);
        assert.deepEqual(embed.fields!.map(field => field.name), ["Tried", "Observed", "Evidence"]);
        assert.ok(embed.fields![2].value.includes(recordLink(ID, check)));
        colors.add(embed.color!);
    }
    assert.equal(colors.size, 3);
    assert.equal(recordStateOf({ recordId: ID, summary: { ...summary, latest: { ...check, outcome: "invented" } } })!.latest, undefined);
});

test("no findings for visits or malformed responses, no private text, injected links, mentions or hidden chat evidence", () => {
    for (const bad of [{ at: -1 }, { tried: "https://site.test" }, { conversation: "tag&x=more" }, { next: "here\nnow" },
        { observed: "<@1234>" }, { next: "@everyone" }, { next: "a".repeat(181) }, { observed: "||spoiler||" }, { revision: "invalid" }]) {
        const state = recordStateOf({ recordId: ID, summary: { ...summary, latest: { ...check, ...bad } } })!;
        assert.equal(state.latest, undefined);
        const manual = testingField(state, state.latest, check.revision, 1000)!;
        assert.match(manual.value, /3 timelines saved.*No assistant findings/);
        assert.doesNotMatch(manual.value, /passed|failed|&c=/i);
    }
    const visit = recordStateOf({ recordId: ID, summary: { ...summary, conversations: 0, timelines: 0, latest: check } })!;
    assert.equal(visit.latest, undefined);
    assert.match(testingField(visit, visit.latest, check.revision, 1000)!.value, /Session opened/);
    assert.equal(testingField({ ...visit, people: 0 }, undefined, undefined, 1000), null);
    assert.equal(recordStateOf({ recordId: ID, summary: { ...summary, people: -1 } }), null);
});

test("a packed checklist keeps the evidence pointer whole or omits the field", () => {
    const long = "*[".repeat(90), state = { ...summary, id: ID };
    const latest = { ...check, tried: long, observed: long, next: long };
    for (const limit of [0, 96, 160, 180, 630, 900, 1600]) {
        const field = testingField(state, latest, check.revision, limit);
        if (!field) { assert.ok(limit < 160); continue; }
        assert.ok(field.value.length <= 1024 && field.value.length + field.name.length <= limit);
        assert.ok(field.value.includes(`[View evidence](<${recordLink(ID, check)}>)`));
    }
});
