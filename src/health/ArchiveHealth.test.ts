import "../testing/nativeStubs.js";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import test, { type TestContext } from "node:test";
import type { ArchiveEntryData } from "../archive/ArchiveEntry.js";
import { ConfigManager } from "../config/ConfigManager.js";
import { GuildConfigs } from "../config/GuildConfigs.js";
import { fakeGuild } from "../testing/FakeGuild.js";
import { WorkQueue } from "../utils/WorkQueue.js";
import { SubmissionStatus } from "../submissions/SubmissionStatus.js";

const { HEALTH, readHealth, scanHealth } = await import("./ArchiveHealth.js");
const { decideTidiness } = await import("./Tidiness.js");
const { reportProblem } = await import("./ProblemReport.js");
const { publishedIndex } = await import("../crea/PublishedIndex.js");
const { ArchiveEntry } = await import("../archive/ArchiveEntry.js");
const { SubmissionConfigs } = await import("../submissions/SubmissionConfigs.js");
const { renderBoardSections, renderDigestSections } = await import("../review/BoardSections.js");

async function fixture(t: TestContext) {
    const holder = fakeGuild(["archiveHealth", "reviewBoard"]);
    const folder = await fs.mkdtemp(path.join(process.cwd(), "test-archive-"));
    t.after(() => fs.rm(folder, { recursive: true, force: true }));
    const id = "123456789012345678";
    const entry = new ArchiveEntry({
        id, code: "IS001", name: "Test sorter", tags: [], attachments: [], images: [], updatedAt: 10,
        post: { threadId: "published", threadURL: "https://discord.com/channels/g/1" }, records: { versions: "1.21+" },
    } as unknown as ArchiveEntryData, folder);
    const state = new ConfigManager(path.join(folder, "bot_state.json"));
    const config = new ConfigManager(path.join(folder, "submission.json"));
    config.setConfig(SubmissionConfigs.STATUS, SubmissionStatus.ACCEPTED);
    config.setConfig(SubmissionConfigs.POST, entry.getData().post!);
    const queue = new WorkQueue();
    const submission = { getConfigManager: () => config, save: () => config.saveConfig(), run: queue.run.bind(queue) };
    const commits: string[] = [];
    const repository = {
        getConfigManager: () => config,
        getIndexManager: () => ({ getSubmissionIDByPostID: async () => id }),
        iterateAllEntries: async (work: (...args: unknown[]) => Promise<void>) => work(entry, null, { id: "channel", name: "Sorters", category: "Storage" }),
        findEntryBySubmissionId: async () => ({ entry }),
        withRepoLock: (work: () => Promise<void>) => work(),
        commitAndPush: async (message: string) => commits.push(message),
    };
    Object.assign(holder, {
        getGuildFolder: () => folder, getBotState: () => state,
        getGuild: () => ({ channels: { cache: new Map() } }),
        getSubmissionsManager: () => ({ getSubmission: async () => submission, cachedSubmission: () => submission }),
        getRepositoryManager: () => repository,
        getDictionaryManager: () => ({ listEntries: async () => [] }),
        getSchema: () => ({ properties: { versions: {} } }),
    });
    t.after(() => holder.getConfigManager().setConfig(GuildConfigs.BOT_FEATURES, []));
    return { holder, entry, folder, state, config, commits };
}

test("a report is a single feedback item visible on the board and digest, only for the current archive post", async t => {
    const { holder, config } = await fixture(t);
    await reportProblem(holder, "old-post", "reader", "1", "Bad link");
    assert.equal(config.getConfig(SubmissionConfigs.FEEDBACK).length, 0);
    await Promise.all(["2", "3"].map(id => reportProblem(holder, "published", "reader", id, "The hopper jams.")));
    assert.equal(config.getConfig(SubmissionConfigs.FEEDBACK).length, 1);
    const scan = await scanHealth(holder);
    assert.equal(scan?.issues.filter(item => item.kind === "report").length, 1);
    const board = await renderBoardSections(holder, Date.now());
    assert.equal(board[0].title, "Archive health");
    assert.match(board[0].lines.join(" "), /reported problem/i);
    assert.deepEqual(board, await renderDigestSections(holder, Date.now()));
    holder.getConfigManager().setConfig(GuildConfigs.BOT_FEATURES, ["reviewBoard"]);
    assert.equal(await scanHealth(holder), null);
    assert.deepEqual(await renderBoardSections(holder, Date.now()), []);
    assert.deepEqual(await renderDigestSections(holder, Date.now()), []);
});

test("the shared board hides an empty health report but keeps real cleanup work and the digest", async t=>{
    const {holder,state}=await fixture(t);
    const current=await scanHealth(holder);
    assert.ok(current && current.pending.length);
    state.setConfig(HEALTH,{...current,issues:[]});
    const pending=await renderBoardSections(holder,Date.now());
    assert.match(pending[0].lines.join(" "),/cleanup suggestion/);
    assert.doesNotMatch(pending[0].lines.join(" "),/No open issues/);
    state.setConfig(HEALTH,{...current,issues:[],pending:[]});
    assert.deepEqual(await renderBoardSections(holder,Date.now()),[]);
    assert.match((await renderDigestSections(holder,Date.now()))[0].lines.join(" "),/No open issues/);
});

test("a cached issue from a retired category disappears from staff views before the next scan", async t => {
    const { holder, state } = await fixture(t);
    const snapshot = (await scanHealth(holder))!;
    const retired = { kind: "cdn", url: "https://discord.com/old", id: "1", code: "IS001", detail: "old.png" };
    state.setConfig<unknown>(HEALTH, { ...snapshot, issues: [retired], pending: [] });
    assert.deepEqual(readHealth(holder)?.issues, []);
    assert.deepEqual(await renderBoardSections(holder, Date.now()), []);
    const digest = await renderDigestSections(holder, Date.now());
    assert.doesNotMatch(JSON.stringify(digest), /IS001|old\.png|discord\.com\/old/);
    state.setConfig<unknown>(HEALTH, { ...snapshot, issues: [retired, { ...retired, kind: "dead" }] });
    assert.deepEqual(readHealth(holder)?.issues.map(issue => issue.kind), ["dead"]);
});

test("a batch decision applies once across simultaneous editors, preserves text and leaves no duplicate suggestion", async t => {
    const { holder, state, entry, folder, commits } = await fixture(t);
    const snapshot = (await scanHealth(holder))!;
    assert.equal(snapshot.pending[0].kind, "version");
    assert.equal(entry.getData().versionRange, undefined);
    const decisions = await Promise.all(["editor1", "editor2"].map(by => decideTidiness(holder, by, snapshot.scan, 0, [0], true)));
    assert.equal(decisions.filter(text => text.includes("Applied 1")).length, 1);
    assert.equal(commits.length, 1);
    assert.equal(state.getConfig(HEALTH)?.pending.length, 0);
    const saved = (await ArchiveEntry.fromFolder(folder))!.getData();
    assert.equal(saved.versionRange?.min, "1.21");
    assert.equal(saved.records.versions, "1.21+");
    assert.equal((await scanHealth(holder))?.pending.length, 0);
});

test("a changed post cannot be tidied from a stale view", async t => {
    const { holder, entry, state, commits } = await fixture(t);
    const snapshot = (await scanHealth(holder))!;
    entry.getData().updatedAt++;
    t.mock.method(console, "error", () => {});
    const result = await decideTidiness(holder, "editor", snapshot.scan, 0, [0], true);
    assert.match(result, /Still pending/);
    assert.equal(commits.length, 0);
    assert.equal(state.getConfig(HEALTH)?.pending.length, 1);
});

test("an editor indexing versions keeps existing metadata and the author's full version text", async t => {
    const { entry, folder } = await fixture(t);
    const original = { timestamp: 42, ...entry.getData(), plugin: { note: "keep" } };
    await fs.writeFile(entry.getDataPath(), JSON.stringify(original));
    const found = (await ArchiveEntry.fromFolder(folder))!;
    found.getData().versionRange = { min: "1.21", source: "versions" };
    await found.savePrivate();
    assert.deepEqual(JSON.parse(await fs.readFile(entry.getDataPath(), "utf8")), { ...original, versionRange: found.getData().versionRange });
});

test("published Crea context is scoped to the entry and archive and omits pruned and hidden content", async t => {
    const { folder, entry, holder } = await fixture(t);
    await fs.mkdir(path.join(folder, "crea"));
    const index = {
        format: "crea-index/1", exported: 100, archive: { id: holder.getGuildId() }, submission: { id: entry.getData().id },
        timelines: [{ branch: 0, published: true, name: "Visible", preview: null }, { branch: 1, published: false, name: "Pruned", preview: null }],
        conversations: [{ title: "Public", hidden: null }, { title: "Hidden", hidden: { reason: "spam" } }],
    };
    await fs.writeFile(path.join(folder, "crea", "index.json"), JSON.stringify(index));
    assert.equal(await publishedIndex("another", entry), null);
    assert.deepEqual(await publishedIndex(holder.getGuildId(), entry), { exported: 100, timelines: [{ branch: 0, name: "Visible", preview: null }], conversations: ["Public"] });
    entry.getData().id = "different";
    assert.equal(await publishedIndex(holder.getGuildId(), entry), null);
});
