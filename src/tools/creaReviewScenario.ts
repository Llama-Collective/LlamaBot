/**
 * Exercise both sides of Crea's finding links without any accounts or services.
 *   node --import tsx src/tools/creaReviewScenario.ts /path/to/crea-checkout
 * Use a local checkout with dependencies installed. The normal bot suite has
 * no dependency on that checkout.
 */
import assert from "node:assert/strict";
import {resolve} from "node:path";
import {pathToFileURL} from "node:url";
import "../testing/nativeStubs.js";

const root = process.argv[2];
if (!root) throw new Error("Supply the path to a local Crea checkout");
globalThis.fetch = async () => { throw new Error("Unexpected network request in the offline review check"); };
const loadCrea = (path: string) => import(pathToFileURL(resolve(root, path)).href);
const {recordStateOf, findingMessage, findingId, activeFailure} = await import("../crea/CreaRecord.js");
const {currentCounts, sessionLink} = await import("../crea/FindingOverview.js");
const {recordSummary} = await loadCrea("server/records/routes.ts");
const {testCopyTarget} = await loadCrea("app/launch/testCopy.ts");

const owner = {user: "150000000000000001", name: "Ava", role: "author"};
const recordId = "B".repeat(22), revision = "150000000000000005", time = 1797713322501;
const file = {id: "150000000000000002", hash: "a".repeat(64), name: "unit.litematic", changed: false};
const conversations = Array.from({length: 43}, (_, i) => ({id: "conv_" + i, owner, revision, at: time + i}));
const rows = new Map(conversations.map(({id, at}, i) => [id, [{
    tool: "tests_run", resultId: "event-" + i, at, tried: "Test " + i, observed: "Counted item transfers",
    outcome: i < 2 ? "fail" : i === 42 ? "mixed" : "pass", files: [{...file}],
    source: {branch: 64, title: "Sorter", from: 0, to: 12, capture: 0, trial: true},
    scripts: [{name: "Reset", revision: 1}], measurements: {values: [["Total", 127]]},
}]]));
const saved = new Map(conversations.map(c => [c.id, 1]));
const fold = {identity: {id: recordId}, people: new Map([[owner.user, owner]]), hidden: new Map(),
    events: [{kind: "timeline", branch: 64, user: owner.user, at: time}], conversations, lastActivity: time + 43};
const inputs = {files: [file], coverage: () => [{name: file.name, state: "tested"}, {name: "wip.schem", state: "untested"}]};
function snapshot(receipt?: string) {
    const summary = recordSummary(fold, (id: string) => rows.get(id), saved, inputs, receipt ? {receipt, recordId} : undefined);
    const state = recordStateOf(JSON.parse(JSON.stringify({recordId, summary})));
    assert.ok(state?.counts && state.featured && state.recent);
    return {state, counts: state.counts, featured: state.featured, recent: state.recent};
}

// Both active failures are older than the 32 most recent announcements.
const {state, counts, featured, recent} = snapshot();
assert.deepEqual([counts.pass, counts.fail, counts.mixed, counts.untested], [40, 2, 1, 1]);
assert.equal(featured.tried, "Test 1");
assert.equal(recent.length, 32);
assert.ok(!recent.some(row => row.conversation === featured.conversation));
const message = await findingMessage(state, featured, revision, false);
assert.deepEqual(message.allowedMentions, {parse: []});
assert.ok(!JSON.stringify(message).includes(file.hash));
const buttons = message.components[0].toJSON().components;
assert.deepEqual(buttons.map(button => "label" in button ? button.label : null), ["Open in Crea", "Add to feedback"]);
assert.ok("url" in buttons[0] && "custom_id" in buttons[1]);
const url = new URL(buttons[0].url);
assert.deepEqual(testCopyTarget(url.hash), {record: recordId, branch: 64,
    chat: {record: recordId, branch: 64, conversation: "conv_1", at: time + 1}});
const receipt = findingId(state, featured);
assert.ok(buttons[1].custom_id.includes(receipt));
assert.deepEqual(snapshot(receipt).recent, [featured]);
assert.equal(activeFailure(featured), true);

// A replaced file, withdrawn evidence or a different owner invalidates the
// affected control even if Discord is still displaying its old message.
assert.equal(currentCounts(state, [{...file, hash: "c".repeat(64)}]), undefined);
rows.get("conv_1")![0].files[0].changed = true;
const stale = snapshot(receipt);
assert.equal(stale.counts.fail, 1);
assert.equal(stale.counts.changed, 1);
assert.equal(activeFailure(stale.recent[0]), false);
fold.hidden.set("conv_1", true);
assert.equal(snapshot(receipt).recent.length, 0);
fold.events[0].user = "150000000000000080";
const mismatch = snapshot();
assert.equal(sessionLink(mismatch.state.id, mismatch.featured), undefined);
console.log("Verified Crea totals, Discord controls, detached session links, file changes, moderation and branch ownership.");
