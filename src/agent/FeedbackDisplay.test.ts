import test from "node:test";
import assert from "node:assert/strict";
import { correctItem, FeedbackIds, itemLine, listOrder, visibleFeedback } from "./FeedbackDisplay.js";
import type { FeedbackItem } from "../submissions/SubmissionState.js";
import { splitCustomId } from "../components/CustomIds.js";

const DAY = 86_400_000;
const base: FeedbackItem = { id: "a1", kind: "question", text: "what if the chest is full", authorId: "200", messageId: "m1", at: 0, addressedTo: "author", state: "open", source: "agent" };

test("an item reads as who asked what, to whom, and for how long", () => {
    assert.equal(itemLine(base, 6 * DAY), "<@200> asked: what if the chest is full · 6 days, unanswered");
    assert.equal(itemLine({ ...base, kind: "feedback", addressedTo: "300" }, DAY + 1), "<@200> said (to <@300>): what if the chest is full · 1 day");
    assert.equal(itemLine({ ...base, state: "resolved" }, DAY), "<@200> asked: what if the chest is full · resolved");
});

test("open items come first, oldest first; settled ones after, newest first", () => {
    const items: FeedbackItem[] = [
        { ...base, id: "s-old", state: "resolved", resolvedAt: 5 },
        { ...base, id: "o-new", at: 9 },
        { ...base, id: "s-new", state: "dismissed", resolvedAt: 8 },
        { ...base, id: "o-old", at: 1 },
    ];
    assert.deepEqual(listOrder(items).map(item => item.id), ["o-old", "o-new", "s-new", "s-old"]);
});

test("a person's correction is recorded, and reopening clears the resolution", () => {
    const resolved = correctItem(base, "resolve", "100", 7);
    assert.deepEqual([resolved.state, resolved.correctedBy, resolved.resolvedAt, resolved.resolution], ["resolved", "100", 7, { note: "marked resolved" }]);
    assert.equal(correctItem(base, "dismiss", "100", 7).state, "dismissed");
    const reopened = correctItem(resolved, "reopen", "300", 9);
    assert.deepEqual([reopened.state, reopened.correctedBy, "resolution" in reopened, "resolvedAt" in reopened], ["open", "300", false, false]);
});

test("the action ids round-trip", () => {
    for (const action of ["resolve", "dismiss", "reopen"] as const) {
        const written = FeedbackIds.action.write({ action, id: "agent-123-0" });
        assert.ok(written.length <= 100);
        assert.deepEqual(FeedbackIds.action.read(splitCustomId(written).args), { action, id: "agent-123-0" });
    }
});

test("the legacy list id opens a private view and page zero never updates the public panel", () => {
    assert.equal(FeedbackIds.list.write(), "fb-list");
    assert.equal(FeedbackIds.list.read([]), undefined);
    for (const page of [0, 4, 23]) {
        assert.equal(FeedbackIds.list.read(splitCustomId(FeedbackIds.list.write(page)).args), page);
    }
    assert.equal(FeedbackIds.list.read(["-1"]), null);
});

test("switching off an individual feature also hides old actions belonging to that feature", () => {
    const report = { ...base, report: true, id: "r" };
    assert.deepEqual(visibleFeedback([base, report], false, true), [report]);
    assert.deepEqual(visibleFeedback([base, report], true, false), [base]);
    assert.deepEqual(visibleFeedback([base, report], false, false), []);
    const manual = { ...base, source: "person" as const };
    assert.deepEqual(visibleFeedback([base, manual, report], false, false, true), [manual]);
});
