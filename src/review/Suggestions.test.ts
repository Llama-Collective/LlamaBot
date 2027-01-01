import "../testing/nativeStubs.js";
import test from "node:test";
import assert from "node:assert/strict";

const { addSuggestion, decideSuggestion, openSuggestions, registerSuggestionKind } = await import("./Suggestions.js");
const { SubmissionConfigs } = await import("../submissions/SubmissionConfigs.js");

/** Enough of a submission for the suggestion store: its config and save. */
function fakeSubmission() {
    const values = new Map<string, unknown>();
    let saves = 0;
    const config = {
        getConfig: (key: { id: string; default: unknown }) => values.has(key.id) ? values.get(key.id) : key.default,
        setConfig: (key: { id: string }, value: unknown) => { values.set(key.id, value); },
    };
    return { submission: { getConfigManager: () => config, save: async () => { saves++; } } as never, saves: () => saves };
}

test("a suggestion is stored once, even after it was decided", () => {
    const { submission } = fakeSubmission();
    const first = addSuggestion(submission, { kind: "move", text: "Move 9", evidence: "chatter", payload: { fromMessageId: "1", toMessageId: "9" } }, 5);
    assert.ok(first);
    assert.equal(addSuggestion(submission, { kind: "move", text: "Move 9 again", evidence: "", payload: { fromMessageId: "1", toMessageId: "9" } }), null);
    assert.ok(addSuggestion(submission, { kind: "move", text: "Move 3", evidence: "", payload: { fromMessageId: "20", toMessageId: "30" } }));
    assert.equal(openSuggestions(submission).length, 2);
});

test("deciding runs the kind's action on accept, records who decided, and refuses a second decision", async () => {
    const { submission, saves } = fakeSubmission();
    const ran: string[] = [];
    registerSuggestionKind("relation", async (_submission, suggestion, by) => { ran.push(`${suggestion.payload.code}:${by}`); });
    const stored = addSuggestion(submission, { kind: "relation", text: "Supersedes IS001", evidence: "", payload: { relation: "supersedes", code: "IS001" } })!;
    assert.equal(await decideSuggestion(submission, stored.id, true, "77"), null);
    assert.deepEqual(ran, ["IS001:77"]);
    const after = (submission as { getConfigManager(): { getConfig(key: unknown): { state: string; decidedBy?: string }[] } }).getConfigManager().getConfig(SubmissionConfigs.STAFF_SUGGESTIONS);
    assert.deepEqual([after[0].state, after[0].decidedBy, saves()], ["accepted", "77", 1]);
    assert.equal(await decideSuggestion(submission, stored.id, false, "77"), "That suggestion was already decided.");
});

test("an action that fails leaves the suggestion open and says why", async () => {
    const { submission } = fakeSubmission();
    registerSuggestionKind("tag", async () => { throw new Error("The channel no longer offers the tag Broken."); });
    const stored = addSuggestion(submission, { kind: "tag", text: "Tag Broken", evidence: "", payload: { tag: "Broken" } })!;
    assert.equal(await decideSuggestion(submission, stored.id, true, "77"), "The channel no longer offers the tag Broken.");
    assert.equal(openSuggestions(submission).length, 1);
});
