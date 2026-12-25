import test from "node:test";
import assert from "node:assert/strict";
import { applyFeedbackBatch, agentFeedbackId, OFF_TOPIC_MIN_MESSAGES, type BatchAnswer, type BatchContext } from "./FeedbackRules.js";
import type { FeedbackItem } from "../submissions/SubmissionState.js";

const AUTHOR = "100";
const CAROL = "200";
const DAN = "300";

function context(extra: Partial<BatchContext> = {}): BatchContext {
    return {
        messages: [
            { id: "m1", authorId: CAROL, at: 1 },
            { id: "m2", authorId: AUTHOR, at: 2 },
            { id: "m3", authorId: DAN, at: 3 },
        ],
        authorIds: [AUTHOR],
        revisionIds: ["r2"],
        now: 10,
        ...extra,
    };
}

function answer(extra: Partial<BatchAnswer> = {}): BatchAnswer {
    return { labels: [], newItems: [], resolved: [], offTopic: null, ...extra };
}

test("the agent's items are added for messages it read, addressed to the authors or someone in the thread", () => {
    const result = applyFeedbackBatch({ items: [], labels: {} }, answer({
        newItems: [
            { messageId: "m1", kind: "question", text: "  asks what happens when the chest is full ", addressedTo: "author" },
            { messageId: "m3", kind: "feedback", text: "wants a tileable version", addressedTo: CAROL },
            { messageId: "nope", kind: "feedback", text: "not in the batch", addressedTo: "author" },
            { messageId: "m3", kind: "feedback", text: "to a stranger", addressedTo: "999" },
        ],
    }), context());
    assert.deepEqual(result.items.map(item => [item.id, item.kind, item.addressedTo, item.text, item.source]), [
        [agentFeedbackId("m1", 0), "question", "author", "asks what happens when the chest is full", "agent"],
        [agentFeedbackId("m3", 0), "feedback", CAROL, "wants a tileable version", "agent"],
    ]);
});

test("an author's own remark is not feedback to themselves, and a person's item or chatter label wins", () => {
    const personItem: FeedbackItem = { id: "person-m3", kind: "feedback", text: "x", authorId: DAN, messageId: "m3", at: 3, addressedTo: "author", state: "open", source: "person" };
    const result = applyFeedbackBatch({ items: [personItem], labels: { m1: { label: "chatter", by: CAROL } } }, answer({
        labels: [{ messageId: "m1", label: "feedback" }, { messageId: "m2", label: "answer" }],
        newItems: [
            { messageId: "m2", kind: "feedback", text: "I should add a diagram", addressedTo: "author" },
            { messageId: "m1", kind: "feedback", text: "marked chatter by a person", addressedTo: "author" },
            { messageId: "m3", kind: "feedback", text: "a person already listed it", addressedTo: "author" },
        ],
    }), context());
    assert.deepEqual(result.items, [personItem]);
    assert.deepEqual(result.labels, { m1: { label: "chatter", by: CAROL }, m2: { label: "answer", by: "agent" } });
});

test("an open agent item is resolved only by a message or revision the batch saw; a person's item never", () => {
    const open: FeedbackItem = { id: "a1", kind: "question", text: "q", authorId: CAROL, messageId: "m0", at: 0, addressedTo: "author", state: "open", source: "agent" };
    const corrected: FeedbackItem = { ...open, id: "a2", correctedBy: CAROL };
    const person: FeedbackItem = { ...open, id: "p1", source: "person" };
    const untouched: FeedbackItem = { ...open, id: "a3" };
    const result = applyFeedbackBatch({ items: [open, corrected, person, untouched], labels: {} }, answer({
        resolved: [
            { itemId: "a1", messageId: "m2", revisionId: null, note: "answered" },
            { itemId: "a2", messageId: "m2", revisionId: null, note: "corrected by a person" },
            { itemId: "p1", messageId: null, revisionId: "r2", note: "a person's" },
            { itemId: "a3", messageId: "old", revisionId: "r1", note: "nothing it saw" },
        ],
    }), context());
    assert.deepEqual(result.items.map(item => [item.id, item.state]), [["a1", "resolved"], ["a2", "open"], ["p1", "open"], ["a3", "open"]]);
    assert.deepEqual(result.items[0].resolution, { messageId: "m2", note: "answered" });
    assert.equal(result.items[0].resolvedAt, 10);
});

test("an off-topic run is reported only when it is long", () => {
    const messages = Array.from({ length: OFF_TOPIC_MIN_MESSAGES + 2 }, (_, i) => ({ id: `m${i}`, authorId: CAROL, at: i }));
    const short = applyFeedbackBatch({ items: [], labels: {} }, answer({ offTopic: { fromMessageId: "m0", toMessageId: "m2", reason: "lunch" } }), context({ messages }));
    assert.equal(short.offTopic, null);
    const long = applyFeedbackBatch({ items: [], labels: {} }, answer({ offTopic: { fromMessageId: "m1", toMessageId: `m${OFF_TOPIC_MIN_MESSAGES}`, reason: "a server's drama" } }), context({ messages }));
    assert.deepEqual(long.offTopic, { fromMessageId: "m1", toMessageId: `m${OFF_TOPIC_MIN_MESSAGES}`, reason: "a server's drama", count: OFF_TOPIC_MIN_MESSAGES });
    const backwards = applyFeedbackBatch({ items: [], labels: {} }, answer({ offTopic: { fromMessageId: "m9", toMessageId: "m0", reason: "x" } }), context({ messages }));
    assert.equal(backwards.offTopic, null);
});
