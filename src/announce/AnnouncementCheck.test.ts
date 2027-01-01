import assert from "node:assert/strict";
import { test } from "node:test";
import { changedSections, checkDraft, compareFiles, factualTitle, fit, minimumSize, type ChangeFacts } from "./AnnouncementCheck.js";

const none: ChangeFacts = { isNew: false, sections: [], filesAdded: [], filesRemoved: [], filesReplaced: [], authorsChanged: false, tagsChanged: false, imagesChanged: false, nameChanged: false };

test("changed sections and files come from the data", () => {
    assert.deepEqual(changedSections({ description: "a", rates: "1" }, { description: "b", rates: "1", notes: "x" }), ["description", "notes"]);
    assert.deepEqual(compareFiles([{ name: "a.litematic", hash: "1" }, { name: "b.png" }], [{ name: "a.litematic", hash: "2" }, { name: "c.zip" }]), { added: ["c.zip"], removed: ["b.png"], replaced: ["a.litematic"] });
});

test("a draft must name exactly the sections that changed and carry a rebuild note when files changed", () => {
    const facts: ChangeFacts = { ...none, sections: ["description"], filesReplaced: ["a.litematic"] };
    assert.deepEqual(checkDraft({ title: "IS001: fixes the jam", body: "Do I need to rebuild? Yes.", size: "major", sectionsMentioned: ["description"] }, facts), []);
    assert.deepEqual(checkDraft({ title: "t", body: "fixed", size: "trivial", sectionsMentioned: ["rates"] }, facts), [
        "names sections that did not change: rates",
        "leaves out sections that changed: description",
        "the files changed but it has no rebuild note",
        "the files changed, so it is not trivial",
    ]);
});

test("the size the data allows, and the factual fallback", () => {
    assert.equal(minimumSize({ ...none, tagsChanged: true }), "trivial");
    assert.equal(minimumSize({ ...none, sections: ["notes"] }), "minor");
    assert.equal(minimumSize({ ...none, filesAdded: ["x"] }), "major");
    assert.equal(factualTitle("IS001", { ...none, sections: ["setup-guide"], filesAdded: ["x"] }), "IS001: updated setup guide, updated files");
    assert.equal(factualTitle("IS001", { ...none, isNew: true }), "IS001: added to the archive");
    assert.equal(fit("one two three four", 10), "one two…");
});
