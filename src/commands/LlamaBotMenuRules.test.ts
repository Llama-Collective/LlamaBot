import assert from "node:assert/strict";
import { test } from "node:test";
import type { FeedbackItem } from "../submissions/SubmissionState.js";
import { markAsChatter, markAsFeedback, menuActions, personFeedbackId, type MessageFacts } from "./LlamaBotMenuRules.js";

const NOTHING: MessageFacts = {
    inSubmission: false,
    hasFiles: false,
    hasText: false,
    fileCandidatesOn: false,
    submissionAgentOn: false,
    mayEdit: false,
    mayLabel: false,
    label: null,
    lookupFound: false,
};

test("only the actions that fit the message are offered", () => {
    assert.deepEqual(menuActions(NOTHING), []);
    const thread: MessageFacts = { ...NOTHING, inSubmission: true, hasFiles: true, hasText: true, fileCandidatesOn: true, mayEdit: true, mayLabel: true };
    assert.deepEqual(menuActions(thread), ["use", "feedback"]);
    assert.deepEqual(menuActions({ ...thread, fileCandidatesOn: false }), ["feedback"], "Use in post needs fileCandidates");
    assert.deepEqual(menuActions({ ...thread, mayEdit: false }), ["feedback"], "Use in post needs the right to edit");
    assert.deepEqual(menuActions({ ...thread, hasFiles: false }), ["feedback"]);
    assert.deepEqual(menuActions({ ...thread, mayLabel: false, mayEdit: false }), []);
    assert.deepEqual(menuActions({ ...thread, label: "feedback" }), ["use", "chatter"], "feedback is relabelled as chatter");
    assert.deepEqual(menuActions({ ...thread, label: "question" }), ["use", "feedback", "chatter"]);
    assert.deepEqual(menuActions({ ...thread, label: "chatter" }), ["use", "feedback"]);
    assert.deepEqual(menuActions({ ...thread, lookupFound: true, submissionAgentOn: true }), ["use", "feedback", "lookup", "translate"]);
});

test("look up and translate work outside submission threads; translate needs the agent and text", () => {
    assert.deepEqual(menuActions({ ...NOTHING, lookupFound: true, hasText: true, submissionAgentOn: true, mayEdit: true, mayLabel: true }), ["lookup", "translate"]);
    assert.deepEqual(menuActions({ ...NOTHING, hasText: true }), []);
    assert.deepEqual(menuActions({ ...NOTHING, submissionAgentOn: true }), []);
});

const MESSAGE = { id: "300000000000000001", authorId: "100000000000000001", content: "The west input jams when both hoppers fill. ".repeat(10), at: 1_000 };
const BY = "100000000000000002";

test("marking feedback labels the message and adds one open item for the authors", () => {
    const next = markAsFeedback({ items: [], labels: {} }, MESSAGE, BY, 2_000);
    assert.deepEqual(next.labels[MESSAGE.id], { label: "feedback", by: BY });
    assert.equal(next.items.length, 1);
    const item = next.items[0];
    assert.equal(item.id, personFeedbackId(MESSAGE.id));
    assert.equal(item.kind, "feedback");
    assert.equal(item.source, "person");
    assert.equal(item.addressedTo, "author");
    assert.equal(item.state, "open");
    assert.equal(item.authorId, MESSAGE.authorId);
    assert.equal(item.messageId, MESSAGE.id);
    assert.equal(item.correctedBy, BY);
    assert.ok(item.text.length <= 200);
    assert.ok(item.text.startsWith("The west input jams"));
    const again = markAsFeedback(next, MESSAGE, BY, 3_000);
    assert.equal(again.items.length, 1, "marking twice keeps one item");
});

test("chatter dismisses the message's open items, and feedback opens a dismissed one again", () => {
    const agentItem: FeedbackItem = { id: "agent-1", kind: "question", text: "?", authorId: MESSAGE.authorId, messageId: MESSAGE.id, at: 1, addressedTo: "author", state: "open", source: "agent" };
    const resolved: FeedbackItem = { ...agentItem, id: "agent-2", messageId: "300000000000000009", state: "resolved", resolvedAt: 5 };
    const chatter = markAsChatter({ items: [agentItem, resolved], labels: { [MESSAGE.id]: { label: "question", by: "agent" } } }, MESSAGE.id, BY);
    assert.deepEqual(chatter.labels[MESSAGE.id], { label: "chatter", by: BY });
    assert.equal(chatter.items[0].state, "dismissed");
    assert.equal(chatter.items[0].correctedBy, BY);
    assert.deepEqual(chatter.items[1], resolved, "other messages' items are untouched");

    const back = markAsFeedback(chatter, MESSAGE, BY, 9);
    assert.equal(back.items.length, 2);
    assert.equal(back.items[0].state, "open");
    assert.equal(back.items[0].id, "agent-1", "the agent's item is reopened, not doubled");
    assert.deepEqual(back.labels[MESSAGE.id], { label: "feedback", by: BY });
});
