import assert from "node:assert/strict";
import { test } from "node:test";
import { acceptedGuideItems, citationsExist, expireProposals, proposalProblem, renderGuide, selectProposals, similarity, type ProposalDraft } from "./GuideCheck.js";
import type { GuideItem, GuideObservation } from "./GuideTypes.js";
import { GUIDE_RUN_INTERVAL_MS } from "./GuideTypes.js";

const obs = (id: string): GuideObservation => ({ id, at: 0, category: "IS", submissionId: "1", text: "x", cites: [{ feedbackId: "f" }] });
const item = (over: Partial<GuideItem>): GuideItem => ({ id: "g1", kind: "check", text: "State the overflow behaviour of the sorter", strength: "should", scope: { category: "IS" }, rationale: "", evidence: ["o1"], status: "accepted", history: [], ...over });
const draft = (over: Partial<ProposalDraft>): ProposalDraft => ({ kind: "check", text: "Test every rotation of the device", strength: "should", scope: { category: "IS" }, rationale: "r", evidence: ["o1"], ...over });

test("an unfiltered guide lists each check once, and categories inherit only accepted server-wide guidance", () => {
    const items = [
        item({ id: "local" }), item({ id: "shared", scope: { guild: true } }),
        item({ id: "fixture", scope: { category: "TG" } }), item({ id: "draft", status: "proposed", scope: { guild: true } }),
    ];
    const list = (code?: string) => acceptedGuideItems(items, code).map(i => i.id);
    assert.deepEqual(list(), ["shared", "local", "fixture"]);
    assert.deepEqual(list("is"), ["shared", "local"]);
    assert.deepEqual(list("TG"), ["shared", "fixture"]);
    assert.deepEqual(list("SP"), ["shared"]);
    assert.deepEqual(list("*"), ["shared"]);
});

test("broadening a proposal cannot bypass evidence, duplicate, lock or conflict checks", () => {
    const observations = [obs("o1"), { ...obs("o2"), category: "TG" }];
    const shared = draft({ scope: { guild: true } });
    const local = item({ text: shared.text });
    assert.equal(proposalProblem({ ...shared, evidence: ["o1", "o2"] }, [], observations), null);
    assert.match(proposalProblem({ ...shared, evidence: ["absent"] }, [], observations)!, /do not exist/);
    assert.match(proposalProblem(shared, [local], observations)!, /repeats accepted/);
    assert.match(proposalProblem(shared, [{ ...local, status: "rejected" }], observations)!, /without new evidence/);
    assert.match(proposalProblem(shared, [{ ...local, status: "candidate", locked: true }], observations)!, /locked/);
    assert.match(proposalProblem(draft({}), [{ ...local, scope: { guild: true } }], observations)!, /repeats accepted/);
    assert.equal(proposalProblem(draft({}), [{ ...local, scope: { category: "TG" } }], observations), null);
    assert.match(proposalProblem({ ...shared, evidence: ["o2"], conflictWith: local.id }, [local], observations)!, /applies here/);
    assert.equal(proposalProblem(draft({ conflictWith: local.id }), [{ ...local, scope: { guild: true }, evidence: ["o2"] }], observations), null);
    assert.deepEqual(selectProposals([draft({}), shared], [], observations), [shared]);
});

test("server-wide proposals share one weekly cap across sources and keep category-specific checks available", () => {
    const observations = [obs("o1"), { ...obs("o2"), category: "TG" }];
    const proposed = ["Observe lamp updates", "Count full boxes", "Time hopper throughput"].map(text =>
        item({ text, scope: { guild: true }, status: "proposed" }));
    const local = draft({ text: "Verify comparator behavior" });
    assert.deepEqual(selectProposals([draft({ scope: { guild: true }, evidence: ["o2"] }), local], proposed, observations), [local]);
});

test("citations must exist in the submission's record", () => {
    const lookup = (id: string) => id === "1" ? { feedbackIds: new Set(["f"]), revisionIds: new Set(["r"]) } : null;
    assert.equal(citationsExist({ submissionId: "1", cites: [{ feedbackId: "f" }, { revisionId: "r" }] }, lookup), true);
    assert.equal(citationsExist({ submissionId: "1", cites: [{ feedbackId: "nope" }] }, lookup), false);
    assert.equal(citationsExist({ submissionId: "1", cites: [] }, lookup), false);
    assert.equal(citationsExist({ submissionId: "2", cites: [{ feedbackId: "f" }] }, lookup), false);
});

test("a proposal needs real evidence and may not repeat what was decided", () => {
    const observations = [obs("o1"), obs("o2")];
    assert.equal(proposalProblem(draft({ evidence: [] }), [], observations), "cites no observations");
    assert.equal(proposalProblem(draft({ evidence: ["o9"] }), [], observations), "cites observations that do not exist: o9");
    assert.equal(proposalProblem(draft({ text: "State the overflow behaviour of this sorter" }), [item({})], observations), "repeats accepted item g1");
    const rejected = item({ status: "rejected", evidence: ["o1"] });
    assert.equal(proposalProblem(draft({ text: "State the overflow behaviour of the sorter" }), [rejected], observations), "repeats rejected item g1 without new evidence");
    assert.equal(proposalProblem(draft({ text: "State the overflow behaviour of the sorter", evidence: ["o1", "o2"], newEvidence: "o2 shows it in a new design" }), [rejected], observations), null);
    assert.equal(proposalProblem(draft({ text: "State the overflow behaviour of the sorter" }), [item({ status: "candidate", locked: true })], observations), "would change locked item g1");
    assert.ok(similarity("Test every rotation", "test EVERY rotation!") > 0.9);
});

test("at most three proposals per category, strongest evidence first, none twice", () => {
    const observations = ["o1", "o2", "o3"].map(obs);
    const drafts = [
        draft({ text: "Check the west rotation for jams", evidence: ["o1"] }),
        draft({ text: "Run it with a full chest of shulker boxes", evidence: ["o1", "o2", "o3"] }),
        draft({ text: "Run it with a full chest of shulker boxes please", evidence: ["o1", "o2"] }),
        draft({ text: "Measure the rate per hour with counters", evidence: ["o1", "o2"] }),
        draft({ text: "Tile it twice and test the seam", evidence: ["o1"] }),
    ];
    const kept = selectProposals(drafts, [item({ status: "proposed", text: "unrelated text entirely here" })], observations);
    assert.deepEqual(kept.map(d => d.text), ["Run it with a full chest of shulker boxes", "Measure the rate per hour with counters"]);
});

test("unreviewed proposals expire back to candidates, and only accepted items are rendered", () => {
    const items = [item({ id: "a", status: "proposed", expiresAt: 5 }), item({ id: "b", status: "proposed", expiresAt: 50 })];
    assert.deepEqual(expireProposals(items, 10), ["a"]);
    assert.equal(items[0].status, "candidate");
    const text = renderGuide("Item sorters", [item({ id: "x", strength: "must", text: "Test every rotation" }), item({ id: "y", status: "rejected", text: "Hidden" })]);
    assert.match(text, /# Testing guide: Item sorters/);
    assert.match(text, /- \*\*must\*\*: Test every rotation <!-- x -->/);
    assert.doesNotMatch(text, /Hidden/);
});

test("new evidence must be in the item's category, unique and newer than an expired suggestion", () => {
    const observations = [obs("a"), obs("b"), { ...obs("c"), category: "other" }];
    const expired = item({ status: "candidate", evidence: ["a"] });
    assert.match(proposalProblem(draft({ evidence: ["c"] }), [], observations)!, /do not exist/);
    assert.match(proposalProblem(draft({ evidence: ["a", "a"] }), [], observations)!, /repeats evidence/);
    assert.match(proposalProblem(draft({ text: expired.text, evidence: ["a"] }), [expired], observations)!, /without new evidence/);
    assert.equal(proposalProblem(draft({ text: expired.text, evidence: ["b"], newEvidence: "Second design" }), [expired], observations), null);
});

test("the weekly cap includes decisions already made, even if staff runs the agent repeatedly", () => {
    const now = 4 * GUIDE_RUN_INTERVAL_MS;
    const items = [0, 1, 2].map(i => item({ id: String(i), status: "rejected", history: [
        { at: now - 10, by: "agent", action: "proposed" }, { at: now - 1, by: "editor", action: "rejected" },
    ] }));
    assert.equal(selectProposals([draft({})], items, [obs("o1")], now).length, 0);
    assert.equal(selectProposals([draft({})], items, [obs("o1")], now + GUIDE_RUN_INTERVAL_MS).length, 1);
});

test("a conflict can flag a locked item only with fresh evidence and cannot be repeated", () => {
    const observations = [obs("o1"), obs("o2")];
    const locked = item({ locked: true });
    const conflict = draft({ conflictWith: locked.id, evidence: ["o2"] });
    assert.equal(proposalProblem(conflict, [locked], observations), null);
    assert.match(proposalProblem({ ...conflict, evidence: ["o1"] }, [locked], observations)!, /no new evidence/);
    assert.match(proposalProblem(conflict, [locked, item({ ...conflict, id: "flag", status: "rejected" })], observations)!, /already flagged/);
    assert.equal(citationsExist({ submissionId: "1", cites: [{ timeline: 0 }] }, () => ({
        timelines: new Set([0]), feedbackIds: new Set(), revisionIds: new Set(),
    })), true);
    assert.equal(citationsExist({ submissionId: "1", cites: [{ timeline: 1 }] }, () => ({
        timelines: new Set([0]), feedbackIds: new Set(), revisionIds: new Set(),
    })), false);
});
