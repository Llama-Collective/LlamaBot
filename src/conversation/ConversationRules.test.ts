import "../testing/nativeStubs.js";
import assert from "node:assert/strict";
import { test } from "node:test";
import type { JSONSchema7 } from "json-schema";
import { conversationRequest, safeText, safeTitle, selectMessages, sourceKey, sourceRange, type SourceMessage } from "./ConversationRules.js";
import { fakeGuild } from "../testing/FakeGuild.js";

const { sourceUploads } = await import("./ConversationFiles.js");
const { checkedDraft, draftConversation, localDraft } = await import("./ConversationDraft.js");
const guild = "106543210000000001", channel = "106543210000000010", command = "106543210000001000";
const bot = "106543210000000003", role = "106543210000000004";
const mention = `<@${bot}>`;
const parse = (text: string) => conversationRequest(text, bot, role);
const here = { guild, channel, command, thread: false, managed: false };
const recent = { selection: "recent" } as const;
const now = 2_000_000_000;
function row(index: number, minutes = 0, text = "A hopper sorter with 2 chests."): SourceMessage {
    return { id: String(BigInt(channel) + BigInt(index)), authorId: "designer", at: now - minutes * 60_000, text, files: [] };
}
function file(id: string, name: string, size = 100) {
    return { id, name, size, spoiler: false, url: `https://cdn.discordapp.com/attachments/${channel}/${id}/${name}?ex=123` };
}

test("only an explicit direct request starts a submission, including user and role mentions", () => {
    for (const text of [
        `${mention} make a new submission automatically from this conversation`,
        `hey, <@!${bot}> please draft a submission from this discussion`,
        `<@&${role}> can you turn this into a submission?`,
        `submit this ${mention}`, `${mention}, make a submission`, `${mention} submit this for review`,
    ]) assert.deepEqual(parse(text), recent, text);
    assert.deepEqual(parse(`${mention} create a submission from the last 8 messages called “Hopper sorter”`), { selection: 8, title: "Hopper sorter" });
    assert.deepEqual(parse(`${mention} submit the marked messages`), { selection: "marked" });
    assert.deepEqual(parse(`${mention} submit this thread`), { selection: "thread" });
    assert.deepEqual(parse(`${mention} make a submission from <https://discord.com/channels/${guild}/${channel}/${row(1).id}> title: Sorter`),
        { ...recent, title: "Sorter", link: { guild, channel, message: row(1).id } });
    for (const text of ["make a submission", `> ${mention} submit this`, `\`${mention} submit this\``, `I told ${mention} submit this`,
        `${mention} how can I make a submission?`, `${mention} don't submit this`, `${mention} is this a submission?`, `<@&999> submit this`,
        `${mention} create a submission from the last -2 messages`, `${mention} submit this and publish`, `${mention} create a submission from https://example.com`]) {
        assert.equal(parse(text), null, text);
    }
});

test("same-channel replies, explicit selections and bounds take precedence without guessing missing endpoints", () => {
    const start = row(1).id, end = row(3).id;
    const reply = { guildId: guild, channelId: channel, messageId: start };
    const marked = { selection: "marked" } as const;
    assert.deepEqual(sourceRange({ ...here, request: recent, reply, managed: true }), { start });
    assert.deepEqual(sourceRange({ ...here, request: { selection: 4 }, reply }), { count: 4 });
    assert.deepEqual(sourceRange({ ...here, request: marked, marks: { startMessageId: start, endMessageId: end } }), { start, end });
    assert.deepEqual(sourceRange({ ...here, request: recent, thread: true }), { thread: true });
    assert.deepEqual(sourceRange({ ...here, request: { ...recent, link: { guild, channel, message: start } } }), { start });
    assert.throws(() => sourceRange({ ...here, request: { ...recent, link: { guild: channel, channel, message: start } } }), /same channel/);
    assert.throws(() => sourceRange({ ...here, request: recent, reply: { ...reply, channelId: guild } }), /same channel/);
    assert.throws(() => sourceRange({ ...here, request: recent, reply: { ...reply, messageId: command } }), /earlier/);
    assert.throws(() => sourceRange({ ...here, request: recent, managed: true }), /Reply/);
    assert.throws(() => sourceRange({ ...here, request: { selection: "thread" } }), /thread/);
    assert.throws(() => sourceRange({ ...here, request: marked, marks: { startMessageId: end, endMessageId: start } }), /in order/);
    assert.throws(() => sourceRange({ ...here, request: marked }), /Mark/);
    for (const count of [0, 51]) assert.throws(() => sourceRange({ ...here, request: { selection: count } }), /50/);
});

test("the default is a short contiguous discussion, explicit selections are exact, and oversized threads fail safely", () => {
    const old = row(1, 36), distant = row(2, 19), first = row(3, 4), last = row(4, 2);
    const rows = [last, old, first, distant];
    assert.deepEqual(selectMessages(rows, {}, now), [first, last]);
    assert.deepEqual(selectMessages(rows, { thread: true }, now), [old, distant, first, last]);
    assert.deepEqual(selectMessages(rows, { count: 3 }, now), [distant, first, last]);
    assert.deepEqual(selectMessages(rows, { start: distant.id, end: first.id }, now), [distant, first]);
    assert.deepEqual(selectMessages(rows, { start: first.id, end: first.id }, now), [first]);
    assert.throws(() => selectMessages([old], {}, now), /recent/);
    assert.throws(() => selectMessages(rows, { start: row(0).id }, now), /endpoints/);
    assert.throws(() => selectMessages(rows, { end: row(5).id }, now), /endpoints/);
    assert.throws(() => selectMessages(rows, { count: 5 }, now), /only 4/);
    assert.throws(() => selectMessages(rows, { thread: true }, now, true), /50/);
    const busy = Array.from({ length: 51 }, (_, i) => row(i));
    assert.equal(selectMessages(busy, {}, now).length, 20);
    assert.throws(() => selectMessages(busy, { start: busy[0].id }, now), /50/);
    assert.equal(sourceKey(channel, [first, last], {}), sourceKey(channel, [last], {}));
    assert.notEqual(sourceKey(channel, [first, last], {}), sourceKey(guild, [first, last], {}));
});

test("only bounded Discord uploads in the source are copied, preferring the latest build and unique names", () => {
    const first = row(1), last = row(2);
    first.files = [file("1","pic.png"), file("2","build.litematic"), file("3","unsafe.exe"),
        { ...file("4","wrong.png"), url: file("5", "wrong.png").url }, { ...file("6","secret.png"), spoiler: true },
        file("7", "SPOILER_preview.webp"), { ...file("8", "foreign.schem"), url: "https://example.com/a.schem" },
        file("9","huge.mp4", 10 * 1024 * 1024), file("10", "empty.png", 0)];
    last.authorId = "second";
    last.files = [file("11", "Build.litematic"), file("12","new pic.jpg")];
    const { picked, count } = sourceUploads([first, last], channel);
    assert.equal(count, 11);
    assert.deepEqual(picked.map(choice => choice.name), ["Build.litematic", "build_2.litematic", "new_pic.jpg", "pic.png"]);
    assert.equal(picked[0].by, "second");
    assert.equal(picked[1].messageId, first.id);
    assert.equal(sourceUploads([first, last], guild).picked.length, 0);
    assert.equal(sourceUploads([{ ...last, files: Array.from({ length: 12 }, (_, i) => file(String(i), "image.png")) }], channel).picked.length, 10);
    assert.equal(sourceUploads([{ ...last, files: [file("1", "one.png", 8 * 1024 * 1024), file("2", "two.png", 2 * 1024 * 1024)] }], channel).picked.length, 1);
});

const schema: JSONSchema7 = { properties: { description: { type: "string" }, features: { type: "array" }, authors: { type: "string" } } };
test("drafts use archive sections and reject unsupported links, figures, credits and source references", () => {
    const rows = [row(1), row(2, 0, "There were 3 hoppers in the earlier revision.")];
    const section = (text: string) => ({ key: "description", text, items: null, remove: false });
    const answer = { title: "Sorter", evidence: [0], sections: [section("A sorter with 2 chests."), { ...section("designer"), key: "authors" }] };
    const draft = checkedDraft(schema, rows, answer, "Actual name");
    assert.deepEqual(draft?.records, { description: "A sorter with 2 chests." });
    assert.equal(draft?.title, "Actual name");
    assert.equal(draft?.generated, true);
    assert.deepEqual(draft?.evidence, [rows[0].id]);
    for (const text of ["A sorter with 3 chests", "A sorter by @everyone", "Visit https://example.org", "Visit discord.gg/example"]) {
        assert.equal(checkedDraft(schema, rows, { ...answer, sections: [section(text)] }), null, text);
    }
    assert.equal(checkedDraft(schema, rows, { ...answer, title: "Sorter 51" }), null);
    for (const evidence of [[], [-1], [3], [0, 0.5]]) assert.equal(checkedDraft(schema, rows, { ...answer, evidence }), null);
});

test("manual fallback works without a model, strips pings, spoilers and links, and handles files alone", async () => {
    assert.equal(safeText("<@12> <#345> @here ||secret|| https://example.org Sorter"), "Sorter");
    assert.equal(safeTitle("**@here** -- Sorter"), "Sorter");
    const holder = fakeGuild(["conversationSubmissions"]);
    Object.assign(holder, { getSchema: () => schema, getBot: () => ({ models: { client: () => null } }) });
    const input = { ...row(10, 0, "A sorter @everyone <@&123> ||hidden|| https://example.org"), files: [file("2", "hopper_sorter.litematic")] };
    const output = await draftConversation(holder, [input]);
    assert.equal(output.generated, false);
    assert.equal(output.title, "hopper sorter");
    assert.deepEqual(output.records, { description: "A sorter" });
    const filesOnly = localDraft({ properties: { authors: { type: "string" }, features: { type: "array" } } }, [{ ...input, text: "" }]);
    assert.match(filesOnly.summary, /original discussion/);
    assert.deepEqual(filesOnly.evidence, [input.id]);
    assert.deepEqual(Object.keys(filesOnly.records), ["features"]);
    assert.throws(() => localDraft({ properties: { versions: { type: "string" } } }, [input]), /descriptive/);
    assert.throws(() => localDraft({}, [input]), /archive/);
    const long = await draftConversation(holder, Array.from({ length: 300 }, (_, i) => row(i, 0, "a".repeat(1500))));
    assert.ok(long.sampled && long.evidence.includes(row(299).id));
});
