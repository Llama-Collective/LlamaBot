import assert from "node:assert/strict";
import { test } from "node:test";
import { deriveTurn, type TurnSnapshot } from "./TurnState.js";

const ALICE = "300000000000000001"; // the author
const BOB = "300000000000000002"; // an endorser
const CAROL = "300000000000000003"; // another endorser
const DAY = 24 * 60 * 60 * 1000;
const NOW = 1_800_000_000_000;

/** A complete submission waiting for one more endorsement, changed to suit each test. */
function snapshot(changes: Partial<TurnSnapshot> = {}): TurnSnapshot {
    return {
        status: "need_endorsement",
        statusReason: "",
        createdAt: NOW - 10 * DAY,
        missingSettings: [],
        onHold: false,
        holdReason: "",
        locked: false,
        lockReason: "",
        endorsersGiven: [BOB],
        endorsementsRequired: 2,
        authors: [ALICE],
        currentRevision: { id: "rev-3", at: NOW - 2 * DAY },
        feedback: [],
        pendingChanges: [],
        candidates: [],
        lastLooked: { [BOB]: { at: NOW - DAY, revisionId: "rev-3" } },
        now: NOW,
        ...changes,
    };
}

test("missing endorsements are the reviewers' turn, waiting since the current revision", () => {
    const state = deriveTurn(snapshot());
    assert.equal(state.turn, "reviewers");
    assert.equal(state.line, "Needs 1 more endorsement · then the author can publish");
    assert.equal(state.waitingSince, NOW - 2 * DAY);
    assert.deepEqual(state.needs, ["1 more endorsement"]);
});

test("a file edit after an endorsement leaves the vote and waiting time in place while marking the update unseen", () => {
    const reviewChange = { at: NOW, by: ALICE, subject: "Files" as const, summary: "updated the files" };
    const result = deriveTurn(snapshot({reviewChange}));
    assert.equal(result.waitingSince, NOW - 2 * DAY);
    assert.deepEqual(result.needs, ["1 more endorsement", "1 endorser has not seen the latest draft"]);
    const looked = deriveTurn(snapshot({reviewChange, lastLooked: {[BOB]: {at:NOW, revisionId:"rev-3"}}}));
    assert.deepEqual(looked.needs, ["1 more endorsement"]);
});

test("the endorsement count is pluralised", () => {
    const state = deriveTurn(snapshot({ endorsersGiven: [], endorsementsRequired: 3 }));
    assert.equal(state.line, "Needs 3 more endorsements · then the author can publish");
});

test("open feedback for the author makes it the author's turn, waiting since the oldest item", () => {
    const state = deriveTurn(snapshot({
        feedback: [
            { kind: "feedback", addressedTo: "author", at: NOW - 3 * DAY },
            { kind: "feedback", addressedTo: ALICE, at: NOW - 4 * DAY },
        ],
    }));
    assert.equal(state.turn, "author");
    assert.equal(state.line, "Waiting for the author: 2 open feedback items");
    assert.equal(state.waitingSince, NOW - 4 * DAY);
    assert.deepEqual(state.needs, ["2 open feedback items for the author", "1 more endorsement"]);
});

test("questions and changes to confirm for the author are counted apart", () => {
    const state = deriveTurn(snapshot({
        feedback: [{ kind: "question", addressedTo: "author", at: NOW - DAY }],
        pendingChanges: [{ forUser: ALICE, at: NOW - 2 * DAY }],
    }));
    assert.equal(state.line, "Waiting for the author: 1 open question and 1 change to confirm");
    assert.equal(state.waitingSince, NOW - 2 * DAY);
});

test("items for reviewers do not move the turn to the author, and are listed in needs", () => {
    const state = deriveTurn(snapshot({
        feedback: [{ kind: "question", addressedTo: "reviewers", at: NOW - 5 * DAY }, { kind: "question", addressedTo: BOB, at: NOW - 6 * DAY }],
    }));
    assert.equal(state.turn, "reviewers");
    assert.equal(state.waitingSince, NOW - 6 * DAY);
    assert.ok(state.needs.includes("2 open questions for reviewers"));
});

test("a hold is the editor's turn, whatever else is open, and says the reason", () => {
    const state = deriveTurn(snapshot({ onHold: true, holdReason: "waiting for a fixed version", feedback: [{ kind: "feedback", addressedTo: "author", at: NOW }] }));
    assert.equal(state.turn, "editor");
    assert.equal(state.line, "On hold by an editor: waiting for a fixed version");
    assert.equal(state.waitingSince, null);
    assert.equal(state.needs[0], "an editor to lift the hold");
    assert.equal(deriveTurn(snapshot({ onHold: true })).line, "On hold by an editor: no reason given");
});

test("a lock on an unpublished submission is the editor's turn", () => {
    const state = deriveTurn(snapshot({ locked: true, lockReason: "duplicate of another post" }));
    assert.equal(state.turn, "editor");
    assert.equal(state.line, "Locked by an editor: duplicate of another post");
});

test("settings not chosen yet are the author's turn, listed in the panel's order", () => {
    const state = deriveTurn(snapshot({ status: "new", missingSettings: ["channel", "tags", "images"] }));
    assert.equal(state.turn, "author");
    assert.equal(state.line, "Waiting for the author: choose the channel, tags and images");
    assert.equal(state.waitingSince, NOW - 10 * DAY);
    assert.equal(deriveTurn(snapshot({ missingSettings: ["attachments"] })).line, "Waiting for the author: choose the attachments");
});

test("without a draft it waits for the first one", () => {
    const state = deriveTurn(snapshot({ status: "new", currentRevision: null }));
    assert.equal(state.turn, "author");
    assert.equal(state.line, "Waiting for the first draft");
    assert.deepEqual(state.needs.slice(0, 1), ["a first draft"]);
});

test("enough endorsements: ready to publish, waiting for the author", () => {
    const state = deriveTurn(snapshot({ status: "waiting", endorsersGiven: [BOB, CAROL], lastLooked: { [BOB]: { at: NOW, revisionId: "rev-3" }, [CAROL]: { at: NOW, revisionId: "rev-3" } } }));
    assert.equal(state.turn, "author");
    assert.equal(state.line, "Ready to publish: waiting for the author");
    assert.equal(state.waitingSince, NOW - 2 * DAY);
    assert.deepEqual(state.needs, ["the author to publish"]);
});

test("an archive that needs no endorsements is ready once complete", () => {
    const state = deriveTurn(snapshot({ endorsersGiven: [], endorsementsRequired: 0, lastLooked: {} }));
    assert.equal(state.line, "Ready to publish: waiting for the author");
});

test("published, rejected and retracted submissions wait on nobody", () => {
    assert.deepEqual(deriveTurn(snapshot({ status: "accepted", onHold: true })), { turn: "none", line: "Published", waitingSince: null, needs: [] });
    assert.equal(deriveTurn(snapshot({ status: "rejected", statusReason: "not a redstone build" })).line, "Rejected: not a redstone build");
    assert.equal(deriveTurn(snapshot({ status: "rejected" })).line, "Rejected");
    assert.equal(deriveTurn(snapshot({ status: "retracted", statusReason: "author asked" })).line, "Retracted: author asked");
    assert.equal(deriveTurn(snapshot({ status: "retracted" })).turn, "none");
});

test("endorsers who have not seen the current revision are noted", () => {
    const state = deriveTurn(snapshot({ currentRevision: { id: "rev-4", at: NOW - DAY } }));
    assert.ok(state.needs.includes("1 endorser has not seen the latest draft"));
    const never = deriveTurn(snapshot({ endorsersGiven: [BOB, CAROL], endorsementsRequired: 3 }));
    assert.ok(never.needs.includes("1 endorser has not seen the latest draft"));
});

test("posted files and changes waiting for others are noted without moving the turn", () => {
    const state = deriveTurn(snapshot({ candidates: [{ at: NOW }, { at: NOW }], pendingChanges: [{ forUser: BOB, at: NOW }] }));
    assert.equal(state.turn, "reviewers");
    assert.ok(state.needs.includes("2 posted files not used in the post"));
    assert.ok(state.needs.includes("1 change waiting for someone to confirm"));
});

test("a thread owner listed among the authors counts as the author", () => {
    const owner = "300000000000000009";
    const state = deriveTurn(snapshot({ authors: [ALICE, owner], pendingChanges: [{ forUser: owner, at: NOW }] }));
    assert.equal(state.turn, "author");
    assert.equal(state.line, "Waiting for the author: 1 change to confirm");
});
