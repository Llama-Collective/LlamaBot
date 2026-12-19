import test from "node:test";
import assert from "node:assert/strict";
import { boardRows, boardText, digestNumbers, median, STUCK_MS, waitingOn, type BoardRow } from "./ReviewBoard.js";
import { assignmentView, rankEditors } from "./AssignmentRules.js";

const DAY = 86_400_000;
const NOW = 100 * DAY;

function row(id: string, extra: Partial<BoardRow> = {}): BoardRow {
    return { id, name: `Sub ${id}`, url: `https://x/${id}`, turn: "reviewers", line: "Needs 1 more endorsement", waitingSince: NOW - DAY, needsEndorsement: true, involved: [], reviewed: false, suggestions: [], ...extra };
}

test("the board lists what waits on reviewers and editors, stuck first, then the longest wait", () => {
    const rows = [
        row("a", { waitingSince: NOW - 2 * DAY }),
        row("b", { turn: "author" }),
        row("c", { waitingSince: NOW - STUCK_MS - DAY }),
        row("d", { turn: "editor", waitingSince: NOW - 5 * DAY }),
        row("e", { turn: "none" }),
    ];
    assert.deepEqual(boardRows(rows, "all", null, NOW).map(entry => entry.id), ["c", "d", "a"]);
    const text = boardText(rows, "all", null, NOW);
    assert.match(text, /^\*\*Stuck \(waiting 7 days or more\)\*\*\n• \[Sub c\]\(https:\/\/x\/c\) · Needs 1 more endorsement · 8 days/);
    assert.ok(text.indexOf("**Waiting on reviewers**") < text.indexOf("**Waiting on an editor**"));
    assert.ok(!text.includes("Sub b") && !text.includes("Sub e"));
});

test("the filters: mine is what the viewer took part in; never reviewed is what nobody but its authors touched", () => {
    const rows = [row("a", { involved: ["10"], reviewed: true }), row("b"), row("c", { involved: ["20"], reviewed: true })];
    assert.deepEqual(boardRows(rows, "mine", "10", NOW).map(entry => entry.id), ["a"]);
    assert.deepEqual(boardRows(rows, "never", "10", NOW).map(entry => entry.id), ["b"]);
    assert.equal(boardText([], "all", null, NOW), "Nothing is waiting on reviewers or editors.");
    assert.equal(boardText(rows, "mine", "99", NOW), "Nothing matches.");
});

test("suggestions and extra sections are listed, and the text is cut to fit with a count of the rest", () => {
    const rows = [row("a", { suggestions: [{ id: "s", kind: "move", text: "Move 9 off-topic messages", evidence: "" }] })];
    const text = boardText(rows, "all", null, NOW, [{ title: "Archive health", lines: ["2 dead links"] }]);
    assert.match(text, /\*\*Suggestions to decide \(1\)\*\*\n• Sub a: Move 9 off-topic messages/);
    assert.match(text, /\*\*Archive health\*\*\n2 dead links$/);
    const many = Array.from({ length: 200 }, (_, i) => row(`r${i}`));
    const cut = boardText(many, "all", null, NOW);
    assert.ok(cut.length <= 4000);
    assert.match(cut, /and \d+ more$/);
    const health = boardText(many, "all", null, NOW, [{ title: "Archive health", lines: ["2 dead links"] }]);
    assert.ok(health.length <= 4000);
    assert.match(health, /and \d+ more\n\*\*Archive health\*\*\n2 dead links$/);
});

test("the digest's numbers: backlog, median wait, stuck, the oldest three; and a reviewer's own list", () => {
    assert.equal(median([]), null);
    assert.equal(median([3, 1, 2]), 2);
    assert.equal(median([4, 1, 2, 3]), 2.5);
    const rows = [
        row("a", { waitingSince: NOW - DAY }),
        row("b", { waitingSince: NOW - 3 * DAY }),
        row("c", { waitingSince: NOW - 9 * DAY }),
        row("d", { turn: "editor", needsEndorsement: false, waitingSince: NOW - 20 * DAY }),
    ];
    const numbers = digestNumbers(rows, NOW);
    assert.deepEqual([numbers.backlog, numbers.medianWait, numbers.stuck, numbers.oldest.map(entry => entry.id)], [3, 3 * DAY, 2, ["d", "c", "b"]]);
    const endorsers = new Map([["a", ["10"]]]);
    const authors = new Map([["b", ["10"]]]);
    assert.deepEqual(waitingOn(rows, "10", entry => endorsers.get(entry.id) ?? [], entry => authors.get(entry.id) ?? [], NOW).map(entry => entry.id), ["c"]);
});

test("editor filters include owned work waiting for its author and show unassigned review work separately", () => {
    const assigned = assignmentView("e", [], { e: { at: NOW, revisionId: "1" } }, "2");
    const open = assignmentView("", [], {}, "1");
    const rows = [
        row("a", { assignment: assigned, turn: "author" }),
        row("b", { assignment: open }),
        row("c", { assignment: assigned, turn: "editor" }),
        row("d", { assignment: open, turn: "author" }),
    ];
    assert.deepEqual(boardRows(rows, "assigned", "e", NOW).map(item => item.id), ["c", "a"]);
    assert.deepEqual(boardRows(rows, "unassigned", "e", NOW).map(item => item.id), ["b"]);
    assert.match(boardText(rows, "assigned", "e", NOW), /draft changed since last look/);
    assert.match(boardText(rows, "all", null, NOW), /1 unassigned/);
    assert.deepEqual(waitingOn(rows, "e", () => [], () => [], NOW).map(item => item.id), ["c", "b"]);
    assert.equal(assignmentView("e", [{ by: "bot", action: "automatic", at: NOW, from: null, to: "e" }], { e: { at: NOW - DAY, revisionId: "1" } }, "1").seen, "new");
});

test("lightest workload first, then area of interest, then longest since an assignment", () => {
    const base = { name: "", active: 1, lastAssigned: 0, interested: false, limit: null };
    const ranked = rankEditors([
        { ...base, id: "regular" }, { ...base, id: "full", limit: 1 },
        { ...base, id: "recent", interested: true, lastAssigned: 20 },
        { ...base, id: "earlier", interested: true, lastAssigned: 10 },
        { ...base, id: "free", active: 0 },
    ]);
    assert.deepEqual(ranked.map(editor => editor.id), ["free", "earlier", "recent", "regular"]);
});
