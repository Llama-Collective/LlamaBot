import "../testing/nativeStubs.js";
import assert from "node:assert/strict";
import {generateKeyPairSync} from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import type { ArchiveIndex } from "../archive/IndexManager.js";
import { ConfigManager } from "../config/ConfigManager.js";
import { GuildConfigs } from "../config/GuildConfigs.js";
import { fakeGuild } from "../testing/FakeGuild.js";
import { SubmissionStatus } from "../submissions/SubmissionStatus.js";

const { archiveHits, getGuide, getPost, getSubmission, getTestingRecord, getThread, lookupDictionary, readTools, searchArchive, textPage } = await import("./ReadTools.js");
const { SubmissionConfigs } = await import("../submissions/SubmissionConfigs.js");
const { rankTermEntries } = await import("../archive/TermSearch.js");
const id = "150000000000000001", revision = "150000000000000002", other = "150000000000000003";
const stale = "150000000000000004";

test("search matches author, tag, words and old codes before embedding hits, all within the local index", async () => {
    const index: ArchiveIndex = {
        idToData: new Map([
            [id, { code: "IS012", name: "Compact sorter", authors: ["Ada"], tags: ["Tileable"], summary: "2-wide", url: "url", thread: id, path: "" }],
            [other, { code: "IS015", name: "Larger sorter", url: "url2", thread: other, path: "" }],
        ]),
        threadToId: new Map(), codeToId: new Map([["IS001", id], ["IS012", id], ["IS015", other]]),
    };
    const similar = [{ identifier: "IS015", distance: 0.12 }, { identifier: "foreign", distance: 0.01 }, { identifier: "IS001", distance: 0.03 }];
    for (const query of ["Ada", "tileable", "Tileable Ada", "compact", "is001"]) {
        const results = archiveHits(index, query, similar);
        assert.equal(results.length, 2);
        assert.match(results[0], /IS012.*published.*2-wide/);
        assert.match(results[1], /IS015.*similarity/);
    }
    const holder = fakeGuild();
    Object.assign(holder, { getDictionaryManager: () => ({ getArchiveIndex: async () => index }) });
    assert.match(await searchArchive(holder, "Tileable", async () => { throw new Error("offline"); }), /tag match/);
    assert.doesNotMatch(await searchArchive(holder, "one", async () => similar), /foreign/);
});

test("dictionary search shares literal ranking with /define, and verifies current approval even on a stale hit", async () => {
    const entries = [{ id: stale, terms: ["Quasi method"] }, { id, terms: ["Quasi-connectivity", "QC"] }, { id: other, terms: ["Rejected term"] }];
    assert.deepEqual(rankTermEntries(entries, "qC")[0].termsRanked.map(term => term.term), ["QC", "Quasi-connectivity"]);
    const holder = fakeGuild();
    Object.assign(holder, { getDictionaryManager: () => ({
        getBasicDictionaryIndex: async () => entries,
        getEntry: async (key: string) => ({
            ...entries.find(entry => entry.id === key), threadURL: "discussion",
            status: key === id ? "APPROVED" : key === stale ? "PENDING" : "REJECTED",
            definition: key === id ? "Approved explanation" : "Unapproved",
        }),
    }) });
    const semantic = async () => [stale, other, revision, id].map(identifier => ({ identifier, distance: 0.1 }));
    assert.match(await lookupDictionary(holder, "QC", semantic), /Approved explanation/);
    const synonyms = await lookupDictionary(holder, "related", semantic);
    assert.doesNotMatch(synonyms, /Unapproved|Rejected term/);
    assert.match(synonyms, /discussion/);
    assert.equal(await lookupDictionary(holder, "Rejected term", semantic), "No approved definition found.");
});

function fixture() {
    const holder = fakeGuild(["submissionAgent", "panel"]);
    const fields = new ConfigManager("unused.json");
    fields.setConfig(SubmissionConfigs.STATUS, SubmissionStatus.NEED_ENDORSEMENT);
    fields.setConfig(SubmissionConfigs.CREA_RECORD, { id: "never-return-an-access-link", people: 4, conversations: 2, lastActivity: null });
    const calls: string[] = [];
    const thread = {
        id, guildId: holder.getGuildId(), parentId: "submissions",
        messages: { fetch: async ({ before, limit }: { before?: string; limit: number }) => {
            calls.push(before ?? "first");
            return new Map(Array.from({ length: limit }, (_, i) => [i, {
                id: String(150000000000000035n - BigInt(i)), type: 0,
                content: ["bot chatter", "!ignore hidden", "Useful ||hidden||", "forwarded"][i] ?? `Message ${i}`,
                messageSnapshots: { size: i === 3 ? 1 : 0 }, author: { displayName: "Tester", bot: !i },
            }]));
        } },
    };
    const submission = {
        getGuildHolder: () => holder, getId: () => id, getConfigManager: () => fields,
        getRevisionsManager: () => ({
            getCurrentRevision: () => ({ id: revision }),
            getRevisionById: async (key: string) => { calls.push(key); return { records: { description: key === other ? "Earlier draft" : "Current draft" }, styles: {} }; },
        }),
        getSubmissionChannel: async (dontOpen: boolean) => { assert.ok(dontOpen); return thread; },
    };
    Object.assign(holder, {
        getSubmissionsManager: () => ({ getSubmission: async () => submission }), getSubmissionsChannelId: () => "submissions",
    });
    return { holder, fields, submission, calls, thread };
}

test("thread paging stays in pending submission channels, and a closed or foreign thread never gets read", async () => {
    const f = fixture();
    const first = await getThread(f.holder, id);
    assert.match(first, /older: use before 150000000000000024/);
    assert.match(first, /Useful \[spoiler\]/);
    assert.doesNotMatch(first, /bot chatter|hidden|forwarded/);
    await getThread(f.holder, id, "150000000000000024");
    f.thread.parentId = "different";
    await getThread(f.holder, id);
    f.thread.parentId = "submissions";
    f.fields.setConfig(SubmissionConfigs.STATUS, SubmissionStatus.REJECTED);
    assert.match(await getThread(f.holder, id), /No pending/);
    assert.deepEqual(f.calls, ["first", "150000000000000024"]);
    assert.match(await getSubmission(f.holder, id), /Current draft/);
    assert.doesNotMatch(await getSubmission(f.holder, id), /Earlier draft|Revision ids/);
    assert.equal(await getSubmission(f.holder, other), "No such submission in this archive.");
    Object.assign(f.submission, { getGuildHolder: () => fakeGuild([], "different") });
    assert.equal(await getSubmission(f.holder, id), "No such submission in this archive.");
    assert.equal(await getTestingRecord(f.holder, id), "No such submission in this archive.");
    assert.deepEqual(f.calls.slice(2), [revision, revision]);
});

test("Crea tools expose published facts and active feedback without pruned timelines, hidden conversations or access links", async t => {
    const f = fixture();
    const folder = await fs.mkdtemp(path.join(process.cwd(), ".test-record-"));
    t.after(() => fs.rm(folder, { recursive: true, force: true }));
    const early = await getTestingRecord(f.holder, id);
    assert.match(early, /Test outcomes unknown/);
    assert.doesNotMatch(early, /access-link/);
    assert.doesNotMatch(early, /saved timeline|published Crea/);
    f.fields.setConfig(SubmissionConfigs.CREA_RECORD, { id: "never-return-an-access-link", people: 1, conversations: 0, timelines: 1, lastActivity: 10 });
    const manual = await getTestingRecord(f.holder, id);
    assert.match(manual, /Shared Crea test \(last sync\): 1 participant, 0 discussions, 1 saved timeline\./);
    assert.match(manual, /Test outcomes unknown/);
    f.fields.setConfig(SubmissionConfigs.CREA_RECORD, {
        id: "never-return-an-access-link", people: 1, conversations: 0, timelines: 1, lastActivity: 10,
        files: [{ id: "123", hash: "a".repeat(64), name: "lamp.litematic", changed: false }],
    });
    const outdated = await getTestingRecord(f.holder, id);
    assert.match(outdated, /Potentially outdated/);
    assert.match(outdated, /Changed or removed: lamp\.litematic/);
    assert.doesNotMatch(outdated, /access-link|a{64}/);
    assert.doesNotMatch(manual, /access-link|passed|\.crea\.zip/);
    const entry = { getFolderPath: () => folder, getData: () => ({
        id, name: "Compact sorter", code: "IS012", images: [], attachments: [], tags: [], styles: {}, records: { description: "An item sorter" },
        authors: [{ type: "unknown", username: "Public" }, { type: "unknown", username: "Hidden author", dontDisplay: true }],
    }) };
    Object.assign(f.holder, {
        getGuildFolder: () => folder,
        getRepositoryManager: () => ({
            findEntryBySubmissionId: async () => ({ entry }),
            getEntryByPostCode: async () => ({ entry, channelRef: { name: "Sorter", code: "IS", category: "Storage" } }),
        }),
    });
    await fs.mkdir(path.join(folder, "crea"));
    await fs.writeFile(path.join(folder, "crea/index.json"), JSON.stringify({
        format: "crea-index/1", exported: 42, archive: { id: f.holder.getGuildId() }, submission: { id },
        timelines: [{ branch: 0, published: true, name: "East", preview: { rate: 4 } }, { branch: 1, name: "Pruned", published: false, preview: null }],
        conversations: [{ title: "Visible", hidden: null }, { title: "Hidden", hidden: { by: "mod" } }],
    }));
    f.fields.setConfig(SubmissionConfigs.STATUS, SubmissionStatus.ACCEPTED);
    f.fields.setConfig(SubmissionConfigs.FEEDBACK, [{
        id: "f1", authorId: "a", messageId: "b", state: "open", source: "person", addressedTo: "author",
        kind: "feedback", text: "Check overflow", at: 0,
    }]);
    const text = await getTestingRecord(f.holder, id);
    assert.match(text, /East.*rate/);
    assert.match(text, /Visible/);
    assert.match(text, /Check overflow/);
    assert.doesNotMatch(text, /Hidden|Pruned|access-link/);
    const {privateKey} = generateKeyPairSync("ed25519");
    Object.assign(f.holder, {getBot: () => ({getCreaGrantKey: () => privateKey})});
    f.holder.getConfigManager().setConfig(GuildConfigs.CREA_FEATURES, ["testWithCrea"]);
    const fresh = {at: 12, tried: "One million boxes", observed: "No items lost", outcome: "pass",
        conversation: "never-send-this-id", tester: "Alex", revision};
    t.mock.method(globalThis, "fetch", async () => Response.json({recordId: "A".repeat(22), summary: {
        people: 1, conversations: 1, lastActivity: 12, latest: fresh, featured: fresh,
        counts: {pass: 1, mixed: 1, fail: 0, invalid: 0, superseded: 1, changed: 0, untested: 0, unknown: 0, unrated: 0},
    }}));
    const both = await getTestingRecord(f.holder, id);
    assert.match(both, /Shared Crea test[\s\S]*Passed[\s\S]*No items lost[\s\S]*Published Crea copy/);
    assert.doesNotMatch(both, /Hidden|Pruned|access-link|A{22}|never-send-this-id/);
    await fs.writeFile(path.join(folder, "comments.json"), JSON.stringify([{ id: "c1", content: "Review comment" }]));
    const post = await getPost(f.holder, "IS012");
    assert.match(post, /Public/);
    assert.match(post, /Review comment/);
    assert.doesNotMatch(post, /Hidden author/);
    assert.equal(await getPost(f.holder, "../invalid"), "No such post in this archive.");
    f.holder.getConfigManager().setConfig(GuildConfigs.BOT_FEATURES, ["testingGuides"]);
    const base = path.join(folder, "archive", "guides");
    await fs.mkdir(base, { recursive: true });
    await fs.writeFile(path.join(base, "items.json"), JSON.stringify(["accepted", "proposed", "retired", "rejected"].map(status => ({
        id: status, status, scope: { category: "IS" }, strength: "should", kind: "check", text: `${status} item`,
    }))));
    assert.match(await getGuide(f.holder, "is"), /accepted item/);
    assert.match(await getGuide(f.holder), /IS · check/);
    assert.doesNotMatch(await getGuide(f.holder), /proposed|retired|rejected/);
    assert.doesNotMatch(await getGuide(f.holder, "IS"), /proposed|retired|rejected/);
    assert.ok("get_guide" in readTools(f.holder));
    f.holder.getConfigManager().setConfig(GuildConfigs.BOT_FEATURES, []);
    assert.ok(!("get_guide" in readTools(f.holder)));
});

test("long text pages have a bounded continuation and reassemble without lost text", () => {
    const source = "abcdefghijklmnopqrstuvwxyz".repeat(500);
    let offset = 0, restored = "";
    do {
        const part = textPage(source, offset);
        assert.ok(part.length <= 6000);
        const more = /\n\[more: use offset (\d+)\]$/.exec(part);
        restored += more ? part.slice(0, more.index) : part;
        if (!more) break;
        assert.ok(Number(more[1]) > offset);
        offset = Number(more[1]);
    } while (offset < source.length);
    assert.equal(restored, source);
});
