import assert from "node:assert/strict";
import { test } from "node:test";
import "../testing/nativeStubs.js";

const { recordLink, recordStateOf, sameRecordState } = await import("./CreaRecord.js");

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
