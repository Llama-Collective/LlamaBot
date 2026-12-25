import assert from "node:assert/strict";
import { test } from "node:test";
import type { JSONSchema7 } from "json-schema";
import {
    isSpellingFix, isTrivialChange, lineDiff, oneLine, validateChecklistPicks, validateEditAnswer, validateTypedRequest,
    type ChecklistAnswer, type ChecklistFacts, type RequestAnswer, type RequestFacts, type SectionAnswer,
} from "./AgentRules.js";

const text = (description: string) => ({ description });

test("typo, case, punctuation and whitespace fixes are trivial", () => {
    assert.equal(isTrivialChange(text("Teh sorter filters one item  type ,fast"), text("The sorter filters one item type, fast.")), true);
    assert.equal(isTrivialChange(text("works in java 1.21+"), text("Works in Java 1.21+")), true);
    assert.equal(isTrivialChange(text("it moves alot of items"), text("It moves a lot of items")), true);
    assert.equal(isTrivialChange(text("**bold*  text"), text("**bold** text")), true);
    assert.equal(isTrivialChange({ features: ["fast", "compcat"] }, { features: ["Fast", "compact"] }), true);
    assert.equal(isTrivialChange(text("see http://example.com/sorter"), text("See https://example.com/sorter")), true);
});

test("a change of words, numbers, signs, links or sections is not trivial", () => {
    assert.equal(isTrivialChange(text("needs 2 hoppers"), text("needs 2 extra hoppers")), false, "word added");
    assert.equal(isTrivialChange(text("needs 2 extra hoppers"), text("needs 2 hoppers")), false, "word removed");
    assert.equal(isTrivialChange(text("3.3 items per second"), text("33 items per second")), false, "number joined");
    assert.equal(isTrivialChange(text("3.3 items per second"), text("3.4 items per second")), false, "number changed");
    assert.equal(isTrivialChange(text("works in 1.17+"), text("works in 1.17")), false, "sign removed");
    assert.equal(isTrivialChange(text("versions 1.17-1.20"), text("versions 1.17 1.20")), false, "range removed");
    assert.equal(isTrivialChange(text("it does not jam"), text("it does now jam")), false, "negation");
    assert.equal(isTrivialChange(text("dont use it"), text("done use it")), false, "negation respelt");
    assert.equal(isTrivialChange(text("put it on top"), text("put it no top")), false, "short word");
    assert.equal(isTrivialChange(text("video https://youtu.be/AbC123"), text("video https://youtu.be/abc123")), false, "link changed");
    assert.equal(isTrivialChange(text("a sorter"), { description: "a sorter", notes: "new" }), false, "section added");
    assert.equal(isTrivialChange({ description: "a sorter", notes: "x" }, text("a sorter")), false, "section removed");
    assert.equal(isTrivialChange({ features: ["fast"] }, { features: "fast" }), false, "kind changed");
    assert.equal(isTrivialChange(text("teh fsat sortr wrks wel"), text("the fast sorter works well")), false, "too many respellings");
    assert.equal(isTrivialChange(text("a fast sorter"), text("a quick sorter")), false, "synonym");
});

test("spelling fixes are small for the word's length", () => {
    assert.equal(isSpellingFix("teh", "the"), true);
    assert.equal(isSpellingFix("now", "not"), false);
    assert.equal(isSpellingFix("hoper", "hopper"), true);
    assert.equal(isSpellingFix("hopper", "dropper"), false);
    assert.equal(isSpellingFix("observr", "observer"), true);
    assert.equal(isSpellingFix("comparater", "comparator"), true);
});

const SCHEMA: JSONSchema7 = {
    type: "object",
    properties: {
        description: { type: "string" },
        features: { type: "array", items: { type: "string" }, minItems: 1 },
        notes: { type: "string" },
    },
    required: ["description", "features"],
};
const CURRENT = { description: "A sorter", features: ["fast", { title: "modes", isOrdered: true, items: ["a", "b"] }], notes: "old" };
const section = (key: string, part: Partial<SectionAnswer>): SectionAnswer => ({ key, text: null, items: null, remove: false, ...part });

test("an edit keeps to the schema's sections and kinds", () => {
    const result = validateEditAnswer([
        section("description", { text: " A compact sorter " }),
        section("features", { items: [{ text: "fast", subitems: [] }, { text: "modes", subitems: ["a", "b", "c"] }] }),
        section("unknown", { text: "x" }),
    ], SCHEMA, CURRENT);
    assert.ok(result);
    assert.deepEqual(result.changed.sort(), ["description", "features"]);
    assert.equal(result.records.description, "A compact sorter");
    assert.deepEqual(result.records.features, ["fast", { title: "modes", isOrdered: true, items: ["a", "b", "c"] }]);
    assert.equal(result.records.notes, "old");
    assert.equal("unknown" in result.records, false);
});

test("an edit's invalid sections are dropped, and nothing valid gives null", () => {
    assert.equal(validateEditAnswer([section("features", { text: "fast" })], SCHEMA, CURRENT), null, "text for a list");
    assert.equal(validateEditAnswer([section("description", { items: [{ text: "x", subitems: [] }] })], SCHEMA, CURRENT), null, "items for text");
    assert.equal(validateEditAnswer([section("description", { remove: true })], SCHEMA, CURRENT), null, "required removed");
    assert.equal(validateEditAnswer([section("features", { items: [] })], SCHEMA, CURRENT), null, "required list emptied");
    assert.equal(validateEditAnswer([section("description", { text: "   " })], SCHEMA, CURRENT), null, "empty text");
    assert.equal(validateEditAnswer([section("description", { text: "x".repeat(5000) })], SCHEMA, CURRENT), null, "too long");
    assert.equal(validateEditAnswer([section("description", { text: "A sorter" })], SCHEMA, CURRENT), null, "no change");
    const removed = validateEditAnswer([section("notes", { remove: true })], SCHEMA, CURRENT);
    assert.deepEqual(removed?.changed, ["notes"]);
    assert.equal(removed && "notes" in removed.records, false);
});

const FACTS: ChecklistFacts = {
    ownerId: "100000000000000001",
    mentionedIds: ["100000000000000002"],
    text: "A sorter made with Bob Smith and <@100000000000000002>.",
    files: [{ id: "f1", name: "preview.png", image: true }, { id: "f2", name: "sorter.litematic", image: false }],
    channels: [{ id: "c1", tags: [{ id: "t1", name: "Compact", moderated: false }, { id: "t2", name: "Tested & Functional", moderated: true }] }],
};
const ANSWER: ChecklistAnswer = {
    authors: [
        { userId: "100000000000000001", name: null, reason: "posted it" },
        { userId: "100000000000000003", name: null, reason: "invented" },
        { userId: null, name: "Bob Smith", reason: "named as co-designer" },
        { userId: null, name: "Ghost", reason: "invented" },
    ],
    channelId: "c1", channelReason: "a sorter",
    tagIds: ["t1", "t2", "t9"], tagsReason: "small",
    imageIds: ["f1", "f2", "zz"], imagesReason: "the preview",
    attachmentIds: ["f2", "f1"], attachmentsReason: "the schematic",
};

test("checklist picks keep only what really exists", () => {
    const picks = validateChecklistPicks(ANSWER, FACTS);
    assert.ok(picks);
    assert.deepEqual(picks.authorIds, ["100000000000000001"]);
    assert.deepEqual(picks.authorNames, ["Bob Smith"]);
    assert.equal(picks.channelId, "c1");
    assert.deepEqual(picks.tags, [{ id: "t1", name: "Compact" }], "offered, not privileged");
    assert.deepEqual(picks.imageIds, ["f1"]);
    assert.deepEqual(picks.attachmentIds, ["f2"]);
    assert.deepEqual(Object.keys(picks.reasons).sort(), ["attachments", "authors", "channel", "images", "tags"]);
});

test("tags need a valid channel, and nothing valid gives null", () => {
    const picks = validateChecklistPicks({ ...ANSWER, channelId: "c9" }, FACTS);
    assert.equal(picks?.channelId, null);
    assert.deepEqual(picks?.tags, []);
    const none: ChecklistAnswer = { authors: [{ userId: "999", name: null, reason: "" }], channelId: null, channelReason: "", tagIds: ["t1"], tagsReason: "", imageIds: ["f2"], imagesReason: "", attachmentIds: ["f1"], attachmentsReason: "" };
    assert.equal(validateChecklistPicks(none, FACTS), null);
});

test("a typed request keeps mentioned people, offered tags and real channels", () => {
    const facts: RequestFacts = {
        mentionedIds: ["100000000000000002"],
        text: "add <@100000000000000002> and Carol as co-authors, tag it compact, remove Dave",
        authorKeys: ["discord:100000000000000001", "unknown:Dave"],
        channelIds: ["c1", "c2"],
        currentChannelId: "c1",
        tags: [{ id: "t1", name: "Compact", moderated: false }, { id: "t2", name: "Tested & Functional", moderated: true }],
        currentTagIds: [],
        privileged: false,
    };
    const answer: RequestAnswer = {
        addAuthors: [{ userId: "100000000000000002", name: null }, { userId: "100000000000000009", name: null }, { userId: null, name: "Carol" }],
        removeAuthors: ["unknown:Dave", "unknown:Eve"],
        addTags: ["t1", "t2"],
        removeTags: ["t1"],
        channelId: "c1",
        editInstruction: null,
    };
    const picks = validateTypedRequest(answer, facts);
    assert.ok(picks);
    assert.deepEqual(picks.addAuthorIds, ["100000000000000002"]);
    assert.deepEqual(picks.addAuthorNames, ["Carol"]);
    assert.deepEqual(picks.removeAuthorKeys, ["unknown:Dave"]);
    assert.deepEqual(picks.addTagIds, ["t1"], "the privileged tag needs an editor");
    assert.deepEqual(picks.removeTagIds, [], "not set");
    assert.equal(picks.channelId, null, "already the channel");
    assert.equal(validateTypedRequest({ ...answer, addAuthors: [], removeAuthors: [], addTags: [], removeTags: [] }, facts), null);
    assert.deepEqual(validateTypedRequest({ ...answer, addTags: ["t2"] }, { ...facts, privileged: true })?.addTagIds, ["t2"]);
});

test("line diff and one-line summaries", () => {
    assert.deepEqual(lineDiff("a\nb\nc", "a\nB\nc"), ["  a", "+ B", "- b", "  c"]);
    assert.equal(oneLine("  Clarified <@123456789012345678> the input side. @everyone\nand more words beyond twelve here now yes"), "Clarified the input side. everyone and more words beyond twelve here now");
});
