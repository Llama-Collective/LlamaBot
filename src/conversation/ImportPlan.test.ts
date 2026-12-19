import "../testing/nativeStubs.js";
import test from "node:test";
import assert from "node:assert/strict";
import type { Message } from "discord.js";
import { fakeGuild } from "../testing/FakeGuild.js";
import { groupPosts, receiptKey, reference, refine, selectedIndices } from "./ImportPlan.js";
import { safeText } from "./ConversationRules.js";
const { groupingHint, importRange, importStep, wantsImport } = await import("./ImportRequests.js");
const { draftMaterial } = await import("./ConversationDraft.js");

const id = (i: number) => String(1500000000000000000n + BigInt(i));
const channel = id(3);
function row(i: number, content: string) {
    return { id: id(i), text: safeText(content), files: [], at: 1000 + i, authorId: id(90) };
}

test("natural legacy requests are distinct from questions and small quick requests", () => {
    for (const text of [
        "please import this channel from the beginning", "can you make submissions from these posts?",
        "make a submission for each post", "help me create a submission", "migrate a legacy archive",
        "turn the whole thread into one submission", "create a submission for the entire channel",
    ]) assert.equal(wantsImport(text), true, text);
    for (const text of ["what is an import?", "how can I make a submission?", "don't import this", "scan health", "make a submission"]) {
        assert.equal(wantsImport(text), false, text);
    }
    assert.equal(wantsImport("create a submission from the last 205 messages", { selection: 205 }), true);
    assert.equal(groupingHint("there is one design per title line"), "heading");
    assert.equal(groupingHint("one per file"), "device");
    assert.equal(groupingHint("a single submission"), "together");
    assert.equal(groupingHint("one for each forum thread"), "thread");
    assert.equal(groupingHint("one per message"), "message");
});

test("only specific approvals work. Selectors must be bounded, positive and fully parsed", () => {
    assert.deepEqual(importStep("create 1, 3-4"), { kind: "create", spec: "1, 3-4" });
    assert.deepEqual(importStep("create all submissions please"), { kind: "create", spec: "all" });
    assert.deepEqual(importStep("rename 3 to Block mover"), { kind: "rename", spec: "3", title: "Block mover" });
    assert.deepEqual(importStep("split 2 at message 5"), { kind: "split", spec: "2", at: "5" });
    assert.deepEqual(importStep("merge 2 and 3"), { kind: "merge", spec: "2 and 3" });
    assert.deepEqual(importStep("only titles containing 'Door'"), { kind: "filter", term: "Door" });
    for (const input of ["yes", "don't create anything", "create 1 and publish", "I said create all", "create -2", "create all <@123>", "create all then delete originals"]) {
        assert.notEqual(importStep(input)?.kind, "create", input);
    }
    assert.deepEqual(selectedIndices("1, 3 and 5-7", 10, 0), [0, 2, 4, 5, 6]);
    for (const input of ["0", "1-12", "1-9999999999999", "-5", "1,c", "3-2", "no", "", "all 2"]) {
        assert.throws(() => selectedIndices(input, 9, 0));
    }
});

test("explicit oldest-to-newest Discord ranges cannot silently widen to another channel or guild", () => {
    const holder = fakeGuild();
    const message = { id: id(300), channelId: channel, author: { id: id(201) } } as Message<true>;
    const base = `https://discord.com/channels/${holder.getGuildId()}/${channel}`;
    assert.deepEqual(importRange(holder, message, `import ${base}/${id(5)} to ${base}/${id(52)}`, message.id), {
        source: channel, start: id(5), end: id(52), includeRelays: false,
    });
    assert.equal(importRange(holder, message, "use the last 2,800 messages", message.id).count, 2800);
    for (const text of [`${base}/${id(52)} ${base}/${id(5)}`, `<#${id(4)}> ${base}`, base.replace(holder.getGuildId(), id(7)),
        `${base}/${id(305)}`, `${base}/bad`, "https://example.invalid/a"]) {
        assert.throws(() => importRange(holder, message, text, message.id), text);
    }
});

test("legacy headings span follow-up messages, unrelated titles can be skipped, split, renamed and merged precisely", () => {
    const rows = ["**Title:** Hopper", "setup", "Title: Elevator", "note", "# Door", "improvement"].map((line, i) => reference(channel, row(i, line), line));
    const posts = groupPosts([{ channel, rows }], "auto");
    assert.deepEqual(posts.map(p => p.title), ["Hopper", "Elevator", "Door"]);
    assert.deepEqual(posts.map(p => p.rows.length), [2, 2, 2]);
    refine(posts, { kind: "only", spec: "1 3" }, 0);
    assert.ok(posts[1].skip);
    refine(posts, { kind: "merge", spec: "1 3" }, 0);
    assert.deepEqual(posts[0].rows.map(r => r.id), [id(0), id(1), id(4), id(5)]);
    assert.notEqual(receiptKey(posts[0]), receiptKey({ title: "all", rows }));
    refine(posts, { kind: "rename", spec: "1", title: "@everyone New name" }, 0);
    assert.equal(posts[0].title, "New name");
    refine(posts, { kind: "split", spec: "1", at: id(4) }, 0);
    assert.deepEqual(posts.map(p => p.rows.length), [2, 2, 2]);
    refine(posts, { kind: "include", spec: "all" }, 0);
    refine(posts, { kind: "filter", term: "new" }, 0);
    assert.deepEqual(posts.map(p => !!p.skip), [false, true, true]);
    posts[0].receipt = "submitted";
    assert.throws(() => refine(posts, { kind: "split", spec: "1" }, 0), /existing submissions/);
});

test("the model sees bounded material from across a long discussion including the last correction", () => {
    const rows = Array.from({ length: 5000 }, (_, i) => row(i, `long notes ${i} ${"x".repeat(400)}`));
    rows[2523].text = "Important correction 2";
    rows.at(-1)!.text = "Final correction!";
    const material = draftMaterial(rows);
    assert.ok(material.transcript.length <= 23000);
    assert.ok(material.sampled);
    assert.match(material.transcript, /Important correction/);
    assert.match(material.transcript, /Final correction/);
    assert.match(material.transcript, /long notes 0 /);
});
