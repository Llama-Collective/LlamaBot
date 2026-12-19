import assert from "node:assert/strict";
import { test } from "node:test";
import type { Candidate } from "../submissions/SubmissionState.js";
import {
    adoptIntoList,
    candidateId,
    candidateKind,
    candidatesLine,
    cutText,
    decided,
    guessRelation,
    namesResemble,
    nameWords,
    openCandidates,
    parseCandidateId,
    replaceTargets,
    revisionBefore,
} from "./CandidateRules.js";

function candidate(overrides: Partial<Candidate>): Candidate {
    return {
        id: "300000000000000001:400000000000000001",
        messageId: "300000000000000001",
        authorId: "100000000000000001",
        authorName: "Bob",
        at: 1_000,
        name: "sorter_v4.litematic",
        url: "https://cdn.discordapp.com/attachments/1/2/sorter_v4.litematic",
        contentType: "application/octet-stream",
        kind: "schematic",
        fromEditor: false,
        note: "",
        relation: "unknown",
        state: "open",
        ...overrides,
    };
}

test("files are classified by name first, then by content type", () => {
    assert.equal(candidateKind("sorter.litematic", null), "schematic");
    assert.equal(candidateKind("Sorter.SCHEM", "application/octet-stream"), "schematic");
    assert.equal(candidateKind("door.schematic", ""), "schematic");
    assert.equal(candidateKind("farm.nbt", undefined), "schematic");
    assert.equal(candidateKind("world.zip", "application/zip"), "zip");
    assert.equal(candidateKind("demo.crea.zip", "application/zip"), "zip");
    assert.equal(candidateKind("world.mcworld", null), "world");
    for (const name of ["a.png", "a.jpg", "a.jpeg", "a.gif", "a.webp"]) assert.equal(candidateKind(name, null), "image", name);
    for (const name of ["a.mp4", "a.webm", "a.mov"]) assert.equal(candidateKind(name, null), "video", name);
    assert.equal(candidateKind("screenshot", "image/png"), "image");
    assert.equal(candidateKind("clip", "video/mp4"), "video");
    assert.equal(candidateKind("notes.txt", "text/plain"), "other");
    assert.equal(candidateKind(".litematic", null), "other");
});

test("a candidate's id is its message and attachment, and reads back", () => {
    const id = candidateId("300000000000000001", "400000000000000002");
    assert.equal(id, "300000000000000001:400000000000000002");
    assert.deepEqual(parseCandidateId(id), { messageId: "300000000000000001", attachmentId: "400000000000000002" });
    assert.equal(parseCandidateId("no-colon"), null);
    assert.equal(parseCandidateId(":x"), null);
    assert.equal(parseCandidateId("x:"), null);
});

test("names drop their extension, copy suffixes, versions and copy words", () => {
    assert.deepEqual(nameWords("Item_Sorter_v4_FIXED.litematic"), ["item", "sorter"]);
    assert.deepEqual(nameWords("sorter (1).litematic"), ["sorter"]);
    assert.deepEqual(nameWords("sorterv2.schem"), ["sorter"]);
    assert.deepEqual(nameWords("1x2 piston door r3.litematic"), ["1x2", "piston", "door"]);
});

test("names of the same design resemble each other; different designs do not", () => {
    assert.ok(namesResemble("sorter.litematic", "sorter_v4.litematic"));
    assert.ok(namesResemble("Sorter (1).litematic", "sorter.litematic"));
    assert.ok(namesResemble("item_sorter.litematic", "item_sorter_fixed.litematic"));
    assert.ok(namesResemble("item_sorter.litematic", "compact_item_sorter.litematic"));
    assert.ok(namesResemble("3x3 piston door.schem", "3x3_piston_door_v2.schem"));
    assert.ok(!namesResemble("flying_machine.litematic", "sorter.litematic"));
    assert.ok(!namesResemble("screenshot.png", "sorter.png"));
    assert.ok(!namesResemble("v2.litematic", "v3.litematic"), "names with no words resemble nothing");
});

test("an editor's file of the same kind with a resembling name is an update; anything else is unknown", () => {
    const current = [{ id: "1", name: "sorter.litematic", contentType: "discord" }, { id: "2", name: "world.zip", contentType: "discord" }];
    assert.equal(guessRelation(true, "schematic", "sorter_v4.litematic", current), "update");
    assert.equal(guessRelation(false, "schematic", "sorter_v4.litematic", current), "unknown", "a suggestion is not presumed an update");
    assert.equal(guessRelation(true, "schematic", "door.litematic", current), "unknown");
    assert.equal(guessRelation(true, "world", "sorter.zip", current), "unknown", "another kind is no update");
    assert.equal(guessRelation(true, "schematic", "sorter.litematic", []), "unknown");
});

test("replace targets are the post's files of the kind, resembling names first", () => {
    const current = [
        { id: "1", name: "door.litematic", contentType: "discord" },
        { id: "2", name: "world.zip", contentType: "discord", wdl: { version: "1.21" } },
        { id: "3", name: "sorter.litematic", contentType: "discord" },
    ];
    assert.deepEqual(replaceTargets("schematic", "sorter_v4.litematic", current).map(file => file.id), ["3", "1"]);
    assert.deepEqual(replaceTargets("world", "new_world.zip", current).map(file => file.id), ["2"]);
    assert.deepEqual(replaceTargets("image", "a.png", current), []);
});

test("adopting replaces in place or adds at the end, and refuses doubles and missing targets", () => {
    const list = [{ id: "a" }, { id: "b" }, { id: "c" }];
    assert.deepEqual(adoptIntoList(list, { id: "n" }, "b"), { list: [{ id: "a" }, { id: "n" }, { id: "c" }], replaced: { id: "b" } });
    assert.deepEqual(adoptIntoList(list, { id: "n" }, null), { list: [{ id: "a" }, { id: "b" }, { id: "c" }, { id: "n" }], replaced: null });
    assert.equal(adoptIntoList(list, { id: "a" }, null), null);
    assert.equal(adoptIntoList(list, { id: "n" }, "missing"), null);
    assert.deepEqual(list, [{ id: "a" }, { id: "b" }, { id: "c" }], "the post's list is not changed in place");
});

test("open candidates come newest first", () => {
    const list = [candidate({ id: "x:1", at: 1 }), candidate({ id: "x:2", at: 3, state: "adopted" }), candidate({ id: "x:3", at: 2 })];
    assert.deepEqual(openCandidates(list).map(found => found.id), ["x:3", "x:1"]);
});

test("the revision before a message counts revisions older than it, in list order", () => {
    const revisions = ["1000", "2000", "3000"];
    assert.equal(revisionBefore(revisions, "2500"), 2);
    assert.equal(revisionBefore(revisions, "500"), 0);
    assert.equal(revisionBefore(revisions, "9999"), 3);
    assert.equal(revisionBefore(["1000", "not-a-snowflake"], "2000"), 1);
});

test("the panel line counts, names at most three, marks suggestions and escapes names", () => {
    const one = [candidate({ authorName: "Bob", name: "sorter_v4.litematic" })];
    assert.equal(candidatesLine(one, 3), "1 file posted since rev 3 · Bob: sorter\\_v4.litematic (suggestion)");
    const many = [
        candidate({ authorName: "Bob", name: "a.litematic" }),
        candidate({ authorName: "Alice", name: "b.png", fromEditor: true }),
        candidate({ authorName: "Carol", name: "c.png" }),
        candidate({ authorName: "Dan", name: "d.png" }),
    ];
    assert.equal(candidatesLine(many, 0), "4 files posted in the thread · Bob: a.litematic (suggestion) · Alice: b.png · Carol: c.png (suggestion) · and 1 more");
});

test("notes are flattened and cut", () => {
    assert.equal(cutText("fixed\n\nthe   west jam", 300), "fixed the west jam");
    assert.equal(cutText("x".repeat(400), 300).length, 300);
    assert.ok(cutText("x".repeat(400), 300).endsWith("…"));
});

test("deciding records who and when, and what was replaced", () => {
    const adopted = decided(candidate({}), "adopted", "100000000000000009", 5_000, "sorter.litematic");
    assert.equal(adopted.state, "adopted");
    assert.equal(adopted.decidedBy, "100000000000000009");
    assert.equal(adopted.decidedAt, 5_000);
    assert.equal(adopted.replaced, "sorter.litematic");
    assert.ok(!("replaced" in decided(candidate({}), "dismissed", "1", 1)));
});
