import "../testing/nativeStubs.js";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { MessageFlags, type ButtonInteraction, type ChatInputCommandInteraction, type StringSelectMenuInteraction, type ModalSubmitInteraction, type ModalBuilder } from "discord.js";
import type { ArchiveEntryData } from "../archive/ArchiveEntry.js";
import { splitCustomId } from "../components/CustomIds.js";
import { ConfigManager } from "../config/ConfigManager.js";
import { GuildConfigs } from "../config/GuildConfigs.js";
import { checkedInteraction } from "../interaction/CheckedInteraction.js";
import { modalFields } from "../testing/ModalFields.js";
import { fakeGuild } from "../testing/FakeGuild.js";
import { TempDataStore } from "../utils/TempDataStore.js";
import { WorkQueue } from "../utils/WorkQueue.js";
import { SubmissionStatus } from "../submissions/SubmissionStatus.js";
import type { Tidy } from "./HealthRules.js";

const { HEALTH, healthQueue, readHealth, scanHealth } = await import("./ArchiveHealth.js");
const { decideTidiness } = await import("./Tidiness.js");
const { ReviewCommand } = await import("../commands/ReviewCommand.js");
const { TidyButton, TidyMenu, TidyVersionModal } = await import("./HealthReview.js");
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
        post: { threadId: "published", threadURL: "https://discord.com/channels/100/1" }, records: { versions: "1.21+" },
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
    const decisions = await Promise.all(["editor1", "editor2"].map(by => decideTidiness(holder, by, snapshot.scan, ["apply"])));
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
    const result = await decideTidiness(holder, "editor", snapshot.scan, ["apply"]);
    assert.match(result, /Still pending/);
    assert.equal(commits.length, 0);
    assert.equal(state.getConfig(HEALTH)?.pending.length, 1);
});

async function tidyFixture(t: TestContext, size: number) {
    const f = await fixture(t);
    const store = new TempDataStore();
    t.after(() => { if (store.intervalId) clearInterval(store.intervalId); });
    Object.assign(f.holder, { getBot: () => ({ getTempDataStore: () => store }) });
    const scan = (await scanHealth(f.holder))!;
    const pending: Tidy[] = [scan.pending[0]];
    for (let i = 1; i < size; i++) {
        pending.push({ kind: "tag", from: "Functional", to: "Tested & Functional", updatedAt: 10, entryId: String(i), code: `IS00${i+1}` });
    }
    f.state.setConfig(HEALTH, { ...scan, pending });
    type Control = { custom_id: string; label: string; disabled?: boolean };
    let screen = "";
    const controls = { beforeEdit: async (_screen: string) => {} };
    const forms: ModalBuilder[] = [];
    const replies: string[] = [];
    const reply = async (payload: unknown) => { replies.push(JSON.stringify(payload)); };
    const interaction = (user = "editor", admin = true) => checkedInteraction({
        attachmentSizeLimit: 8192, member: { roles: { cache: new Map() } }, user: { id: user },
        inGuild: () => true, inCachedGuild: () => true, memberPermissions: { has: () => admin },
        deferred: false, replied: false, reply, followUp: reply,
        async deferReply(options: { flags: number }) {
            assert.equal(options.flags, MessageFlags.Ephemeral);
            this.deferred = true;
        },
        async deferUpdate() { this.deferred = true; },
        isButton: () => true, showModal: async (form: ModalBuilder) => { forms.push(form); },
        message: { flags: { has: () => false } },
        async editReply(payload: unknown) {
            const next = JSON.stringify(payload);
            await controls.beforeEdit(next);
            screen = next;
        },
    });
    const open = async (page = 1) => {
        const command = Object.assign(interaction(), { options: { getSubcommand: () => "tidy", getInteger: () => page } });
        await new ReviewCommand().execute(f.holder, command as unknown as ChatInputCommandInteraction);
        assert.equal(JSON.parse(screen).flags, MessageFlags.IsComponentsV2);
    };
    const button = new TidyButton();
    const find = (label: string, index = 0): Control => {
        const rows = JSON.parse(screen).components[0].components as { components?: Control[] }[];
        const control = rows.flatMap(row => row.components ?? []).filter(item => item.label === label)[index];
        assert.ok(control, `Missing ${label} ${index} in ${screen}`);
        return control;
    };
    const click = async (control: Control, user = "editor", admin = true) => {
        const { id, args } = splitCustomId(control.custom_id);
        assert.equal(id, button.getID());
        const input = button.customId.read(args);
        assert.ok(input);
        await button.execute(f.holder, interaction(user, admin) as unknown as ButtonInteraction, input);
    };
    const oldMenu = async () => new TidyMenu().execute(f.holder,
        Object.assign(interaction(), { values: ["0"] }) as unknown as StringSelectMenuInteraction, { scan: scan.scan, offset: 0 });
    const submitVersion = async (mode: string, version: string, through = "") => {
        const form = new TidyVersionModal();
        const input = form.customId.read(splitCustomId(forms.at(-1)!.toJSON().custom_id).args);
        assert.ok(input);
        const modal = Object.assign(interaction(), { isButton: () => false, isFromMessage: () => true,
            fields: modalFields({ mode: [mode], version, through }) });
        await form.execute(f.holder, modal as unknown as ModalSubmitInteraction, input);
    };
    return { ...f, store, scan, replies, controls, open, find, click, oldMenu, forms, submitVersion, screen: () => screen, snapshot: () => readHealth(f.holder)! };
}

test("a corrected version stays in the cross-page preview until save, survives mark-page and cannot be overwritten by old tidy", async t => {
    const f = await tidyFixture(t, 6);
    await f.open();
    await f.click(f.find("Edit version"));
    assert.equal(f.forms.length, 1);
    await f.submitVersion("range", "1.21.10", "1.21.4");
    assert.match(f.replies.at(-1)!, /both ends in order/);
    assert.equal(f.commits.length, 0);
    await f.submitVersion("range", "1.21.4", "1.21.10");
    assert.match(f.screen(), /Your version filter.*1.21.4 through 1.21.10/);
    await f.click(f.find("Mark page to apply"));
    assert.match(f.screen(), /1.21.4 through 1.21.10/);
    await f.click(f.find("Clear this page"));
    assert.match(f.screen(), /1.21 or later/);
    await f.click(f.find("Edit version"));
    await f.submitVersion("tested", "26.4.1");
    await f.click(f.find("Next"));
    await f.submitVersion("exact", "1.19");
    assert.match(f.replies.at(-1)!, /expired/);
    await f.click(f.find("Dismiss"));
    assert.equal(f.commits.length, 0);
    assert.equal(f.entry.getData().versionRange, undefined);
    await f.click(f.find("Save 2 choices"));
    assert.deepEqual(f.entry.getData().versionRange, { source: "manual", tested: "26.4.1" });
    assert.equal(f.entry.getData().records.versions, "1.21+");
    assert.equal(f.commits.length, 1);
    const staleScan = { ...f.scan, scan: "old-suggestion" };
    f.state.setConfig(HEALTH, staleScan);
    t.mock.method(console, "error", () => {});
    assert.match(await decideTidiness(f.holder, "editor", staleScan.scan, ["apply"]), /Still pending/);
    assert.equal(f.commits.length, 1);
    assert.equal((await scanHealth(f.holder))?.pending.length, 0);
});

test("tidy previews independent choices and applies, dismisses and leaves pending in one save", async t => {
    const f = await tidyFixture(t, 6);
    await f.open();
    assert.match(f.screen(), /Page 1 of 2/);
    assert.ok(f.screen().includes("[IS001](<https://discord.com/channels/100/1>)"));
    assert.match(f.screen(), /1.21 or later/);
    assert.equal(f.find("Save choices").disabled, true);
    const first = f.find("Apply"), second = f.find("Dismiss", 1);
    await Promise.all([f.click(first), f.click(second)]);
    assert.match(f.screen(), /All pages · 1 to apply · 1 to dismiss · 4 left pending/);
    assert.ok(f.find("Undo apply") && f.find("Undo dismiss"));
    assert.equal(f.find("Next").disabled, false);
    assert.equal(f.snapshot().scan, f.scan.scan);
    assert.equal(f.commits.length, 0);
    const save = f.find("Save 2 choices");
    await Promise.all([f.click(save), f.click(save)]);
    assert.equal(f.commits.length, 1);
    assert.deepEqual(f.snapshot().pending.map(item => item.code), ["IS003", "IS004", "IS005", "IS006"]);
    assert.equal(f.snapshot().decided.length, 2);
    assert.match(f.screen(), /Applied 1 · Dismissed 1/);
    assert.equal(f.find("Save choices").disabled, true);
});

test("tidy keeps choices across three pages, scopes bulk actions to the page and saves the entire review once", async t => {
    const f = await tidyFixture(t, 11);
    await f.open();
    const old = f.find("Dismiss", 4);
    await f.click(f.find("Apply"));
    await f.click(f.find("Dismiss", 2));
    await f.click(f.find("Next"));
    assert.match(f.screen(), /Page 2 of 3/);
    assert.equal(f.find("Clear this page").disabled, true);
    assert.equal(f.find("Previous").disabled, false);
    assert.ok(f.find("Save 2 choices"));
    await f.click(old);
    assert.doesNotMatch(f.screen(), /Undo dismiss/);
    await f.click(f.find("Mark page to apply"));
    assert.match(f.screen(), /6 to apply · 1 to dismiss/);
    await f.click(f.find("Clear this page"));
    assert.match(f.screen(), /1 to apply · 1 to dismiss/);
    await f.click(f.find("Mark page to dismiss"));
    await f.click(f.find("Undo dismiss", 2));
    await f.click(f.find("Previous"));
    assert.ok(f.find("Undo apply") && f.find("Undo dismiss"));
    await f.click(f.find("Next"));
    await f.click(f.find("Next"));
    assert.equal(f.find("Next").disabled, true);
    await f.click(f.find("Dismiss"));
    assert.match(f.screen(), /All pages · 1 to apply · 6 to dismiss · 4 left pending/);
    assert.equal(f.snapshot().pending.length, 11);
    assert.equal(f.snapshot().scan, f.scan.scan);
    assert.deepEqual(f.snapshot().decided, []);
    assert.equal(f.commits.length, 0);
    const save = f.find("Save 7 choices");
    await Promise.all([f.click(save), f.click(save)]);
    assert.equal(f.commits.length, 1);
    assert.equal(f.snapshot().decided.length, 7);
    assert.deepEqual(f.snapshot().pending.map(item => item.code), ["IS002", "IS004", "IS005", "IS008"]);
    assert.match(f.screen(), /Applied 1 · Dismissed 6/);
});

test("tidy can start on a later page, go back, and leave failures anywhere pending after one save", async t => {
    const f = await tidyFixture(t, 7);
    await f.open(2);
    await f.click(f.find("Dismiss"));
    await f.click(f.find("Previous"));
    await f.click(f.find("Apply"));
    f.entry.getData().updatedAt++;
    t.mock.method(console, "error", () => {});
    await f.click(f.find("Save 2 choices"));
    assert.match(f.screen(), /Dismissed 1.*Still pending.*IS001/);
    assert.equal(f.snapshot().pending.length, 6);
    assert.ok(f.snapshot().pending.every(item => item.code !== "IS006"));
    assert.equal(f.commits.length, 0);
});

test("old second-page controls cannot mark other pages and incomplete scan choices never save", async t => {
    const f = await tidyFixture(t, 8);
    await f.click({ custom_id: `health-batch|${f.scan.scan}|5|dismiss`, label: "Dismiss this page" });
    assert.match(f.screen(), /0 to apply · 3 to dismiss · 5 left pending/);
    await f.click(f.find("Previous"));
    assert.doesNotMatch(f.screen(), /Undo dismiss/);
    assert.match(await decideTidiness(f.holder, "editor", f.scan.scan, ["apply"]), /Invalid choices/);
    assert.equal(f.commits.length, 0);
    assert.deepEqual(f.snapshot().decided, []);
    await f.click(f.find("Save 3 choices"));
    assert.equal(f.snapshot().pending.length, 5);
    assert.ok(f.snapshot().pending.every(item => Number(item.code.slice(2)) <= 5));
});

test("tidy shows queue and per-entry progress before a slow save, then restores controls on the next page", async t => {
    const f = await tidyFixture(t, 3);
    await f.open();
    await f.click(f.find("Apply"));
    await f.click(f.find("Dismiss", 1));
    const save = f.find("Save 2 choices");
    const allowStart = Promise.withResolvers<void>();
    const allowCommit = Promise.withResolvers<void>();
    const queue = healthQueue(f.holder).run(() => allowStart.promise);
    const started = Promise.withResolvers<void>();
    const repo = f.holder.getRepositoryManager();
    const push = repo.commitAndPush.bind(repo);
    t.mock.method(repo, "commitAndPush", async (message: string) => {
        started.resolve();
        await allowCommit.promise;
        return push(message);
    });
    const saving = f.click(save);
    try {
        await new Promise(resolve => setImmediate(resolve));
        assert.match(f.screen(), /Waiting for another archive update/);
        assert.doesNotMatch(f.screen(), /health-batch/);
        allowStart.resolve();
        await started.promise;
        assert.match(f.screen(), /Saving cleanup choices/);
        assert.match(f.screen(), /0 of 2 processed/);
        assert.match(f.screen(), /Updating the version filter for \*\*IS001/);
        assert.match(f.screen(), /Started <t:\d+:R>/);
        assert.equal(f.commits.length, 0);
    } finally {
        allowStart.resolve();
        allowCommit.resolve();
        await Promise.all([queue, saving]);
    }
    assert.match(f.screen(), /Applied 1 · Dismissed 1/);
    assert.ok(f.find("Apply"));
    assert.equal(f.commits.length, 1);
});

test("a failed progress edit does not interrupt saving or overwrite the final tidy receipt", async t => {
    const f = await tidyFixture(t, 2);
    await f.open();
    await f.click(f.find("Apply"));
    let failed = 0;
    f.controls.beforeEdit = async text => {
        if (text.includes("Saving cleanup choices")) {
            failed++;
            throw new Error("Discord temporarily unavailable");
        }
    };
    await f.click(f.find("Save 1 choice"));
    assert.ok(failed > 0);
    assert.match(f.screen(), /Applied 1/);
    assert.doesNotMatch(f.screen(), /Saving cleanup choices/);
    assert.equal(f.commits.length, 1);
});

test("tidy supports undo, switching sides, clearing, navigation and dismissing a single suggestion", async t => {
    const f = await tidyFixture(t, 6);
    await f.open();
    await f.click(f.find("Apply", 2));
    await f.click(f.find("Dismiss", 2));
    assert.match(f.screen(), /0 to apply · 1 to dismiss/);
    await f.click(f.find("Undo dismiss"));
    assert.equal(f.find("Save choices").disabled, true);
    await f.click(f.find("Mark page to dismiss"));
    assert.ok(f.find("Save 5 choices"));
    await f.click(f.find("Clear this page"));
    await f.click(f.find("Next"));
    assert.match(f.screen(), /Page 2 of 2/);
    assert.doesNotMatch(f.screen(), /Mark all/);
    await f.click(f.find("Previous"));
    await f.click(f.find("Next"));
    await f.click(f.find("Dismiss"));
    await f.click(f.find("Save 1 choice"));
    assert.match(f.screen(), /Page 1 of 1/);
    assert.doesNotMatch(f.screen(), /IS006/);
    assert.equal(f.snapshot().pending.length, 5);
    assert.equal(f.commits.length, 0);
});

test("tidy guards private previews, changed choices, stale scans and expired buttons", async t => {
    const f = await tidyFixture(t, 3);
    await f.open();
    await f.click(f.find("Apply"));
    const save = f.find("Save 1 choice");
    await f.click(save, "other-editor");
    assert.match(f.replies.at(-1)!, /expired/);
    await f.click(save, "editor", false);
    assert.match(f.replies.at(-1)!, /Editors and admins/);
    await f.click(f.find("Dismiss", 1));
    await f.click(save);
    assert.match(f.replies.at(-1)!, /choices changed/);
    const changed = f.find("Save 2 choices");
    f.state.setConfig(HEALTH, { ...f.snapshot(), scan: "new", pending: f.snapshot().pending.slice(1) });
    await f.click(changed);
    assert.match(f.screen(), /list changed/);
    assert.match(f.screen(), /Kept 1 choice/);
    assert.ok(f.find("Save 1 choice") && f.find("Undo dismiss"));
    for (const entry of f.store.entries.values()) entry.expiresAt = Date.now();
    await f.click(f.find("Dismiss"));
    assert.match(f.replies.at(-1)!, /expired/);
    assert.equal(f.commits.length, 0);
    assert.deepEqual(f.snapshot().decided, []);
});

test("a rescan keeps manual versions on the same entry across pages and drops choices for changed entries", async t => {
    const f = await tidyFixture(t, 7);
    await f.open();
    await f.click(f.find("Edit version"));
    await f.submitVersion("exact", "1.20.2");
    await f.click(f.find("Dismiss", 1));
    const same = f.snapshot();
    f.state.setConfig(HEALTH, { ...same, scan: "identical", pending: structuredClone(same.pending) });
    await f.click(f.find("Next"));
    assert.match(f.screen(), /Page 2 of 2/);
    await f.click(f.find("Dismiss"));
    const [version, tag, ...remaining] = same.pending;
    f.state.setConfig(HEALTH, { ...same, scan: "different", pending: [{ ...tag, updatedAt: 11 }, ...remaining, version] });
    await f.click(f.find("Save 3 choices"));
    assert.match(f.screen(), /Kept 2 choices/);
    assert.match(f.screen(), /1.20.2 only/);
    assert.equal(f.commits.length, 0);
    assert.equal(f.snapshot().decided.length, 0);
    await f.click(f.find("Save 2 choices"));
    assert.equal(f.snapshot().decided.length, 2);
    assert.equal(f.snapshot().pending[0].code, tag.code);
    assert.equal(f.entry.getData().versionRange?.exact, "1.20.2");
    assert.equal(f.commits.length, 1);
});

test("a new scan while Save waits in the queue returns a refreshed preview without losing unchanged choices", async t => {
    const f = await tidyFixture(t, 3);
    await f.open();
    await f.click(f.find("Dismiss", 1));
    const release = Promise.withResolvers<void>();
    const queue = healthQueue(f.holder).run(async () => {
        await release.promise;
        f.state.setConfig(HEALTH, { ...f.snapshot(), scan: "shorter", pending: f.snapshot().pending.slice(1) });
    });
    const saving = f.click(f.find("Save 1 choice"));
    await new Promise(resolve => setImmediate(resolve));
    release.resolve();
    await Promise.all([queue, saving]);
    assert.match(f.screen(), /Kept 1 choice/);
    assert.ok(f.find("Undo dismiss"));
    assert.equal(f.snapshot().decided.length, 0);
    await f.click(f.find("Save 1 choice"));
    assert.deepEqual(f.snapshot().pending.map(row => row.code), ["IS003"]);
});

test("an older tidy menu or batch button must be previewed before saving", async t => {
    const f = await tidyFixture(t, 2);
    await f.oldMenu();
    assert.match(f.screen(), /1 to apply · 0 to dismiss/);
    await f.click({ custom_id: `health-batch|${f.scan.scan}|0|dismiss`, label: "Dismiss this page" });
    assert.match(f.screen(), /0 to apply · 2 to dismiss/);
    assert.deepEqual(f.snapshot().decided, []);
    await f.click(f.find("Save 2 choices"));
    assert.match(f.screen(), /No cleanup suggestions pending/);
    assert.equal(f.commits.length, 0);
});

test("a failed tidy change stays pending beside an untouched item after other choices succeed", async t => {
    const f = await tidyFixture(t, 3);
    await f.open();
    await f.click(f.find("Apply"));
    await f.click(f.find("Dismiss", 1));
    f.entry.getData().updatedAt++;
    t.mock.method(console, "error", () => {});
    await f.click(f.find("Save 2 choices"));
    assert.match(f.screen(), /Dismissed 1.*Still pending.*IS001/);
    assert.deepEqual(f.snapshot().pending.map(item => item.code), ["IS001", "IS003"]);
    assert.equal(f.commits.length, 0);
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
