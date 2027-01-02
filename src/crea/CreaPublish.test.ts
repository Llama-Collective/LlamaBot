import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { generateKeyPairSync } from 'node:crypto';
import { test, type TestContext } from 'node:test';
import '../testing/nativeStubs.js';
import type { CopyRepository, CreaPublishChoice, CreaTransport } from './CreaPublish.js';

const {
    awaitExport, commitCopy, copyToArchive, draftPrune, exportJobOf, listedTimelines, pruneAnswerOf, timelineOption,
    CREA_FOLDER, CREA_INDEX_FILE, CREA_SESSION_FILE,
} = await import('./CreaPublish.js');

const { privateKey: key } = generateKeyPairSync('ed25519');
const target = { archive: '1468691604553597062', submission: '1583393503222824980', key };
const editor = { by: '239078039831445504', name: 'Ed', role: 'editor' as const };
const choice: CreaPublishChoice = { ...editor, leaveOut: [3], at: 1 };

/** The fields of a signed `m1` message. */
function fields(message: string): Record<string, unknown> {
    return JSON.parse(Buffer.from(message.split('.')[1], 'base64url').toString('utf8'));
}

/** A Crea that answers each message from a script, recording what it was sent and how long the bot waited. */
function scripted(answers: Array<unknown | Error>, file = Buffer.from('zip bytes')) {
    const sent: Record<string, unknown>[] = [], waits: number[] = [];
    const transport: CreaTransport = {
        send: async message => {
            sent.push(fields(message));
            const next = answers.shift();
            if (next instanceof Error) throw next;
            return next;
        },
        fetchFile: async message => { sent.push(fields(message)); return file; },
        sleep: async ms => { waits.push(ms); },
    };
    return { transport, sent, waits };
}

const job = (state: string, extra: object = {}) => ({ job: 'J'.repeat(22), state, revision: 'base:1@2', message: null, leftOut: null, needed: null, bytes: null, final: false, ...extra });
const ready = {
    state: 'ready', revision: 'r', draft: {
        timelines: [{ branch: 0, owner: null, ownerName: null, name: 'main', parent: null }, { branch: 3, owner: '1', ownerName: 'Alice', name: 'scratch', parent: 0 }],
        leaveOut: [{ branch: 3, reason: 'an abandoned try' }], keep: [{ branch: 0, reason: 'the device' }], summary: 'One try left out.',
    },
};

test('the prune draft is polled while Crea drafts, as the editor, and read strictly', async () => {
    const { transport, sent, waits } = scripted([{ state: 'drafting', revision: 'r' }, { state: 'drafting', revision: 'r' }, ready]);
    const answer = await draftPrune(transport, target, editor, 90_000, 3_000);
    assert.equal(answer.state, 'ready');
    assert.deepEqual(answer.state === 'ready' ? answer.draft.leaveOut : null, [{ branch: 3, reason: 'an abandoned try' }]);
    assert.deepEqual(waits, [3_000, 3_000]);
    assert.deepEqual(sent.map(m => [m.kind, m.submission, m.by, m.role]), Array(3).fill(['prune', target.submission, editor.by, 'editor']));
    assert.equal(new Set(sent.map(m => m.jti)).size, 3, 'each poll is a fresh message');
    assert.throws(() => pruneAnswerOf({ state: 'ready', draft: { timelines: [{ branch: -1 }], leaveOut: [], keep: [] } }), /unknown shape/);
    assert.throws(() => pruneAnswerOf({ state: 'odd' }), /unknown shape/);
});

test('the draft stops being polled after its wait, answering that Crea is still drafting', async () => {
    const { transport, waits } = scripted(Array(10).fill({ state: 'drafting' }));
    assert.deepEqual(await draftPrune(transport, target, editor, 6_000, 3_000), { state: 'drafting' });
    assert.deepEqual(waits, [3_000, 3_000]);
});

test('an export is polled until done, through crashes Crea retries and an unreachable Crea, and stops on a final refusal', async () => {
    const polls = [1, 2, 3, 4, 5];
    let crea = scripted([job('queued'), new Error('fetch failed'), job('failed', { message: 'The export failed: out of memory' }), job('running'), job('done', { leftOut: [3], needed: [] })]);
    const done = await awaitExport(crea.transport, target, choice, polls);
    assert.equal(done.state, 'done');
    assert.deepEqual(done.leftOut, [3]);
    assert.deepEqual(crea.sent.map(m => m.leaveOut), Array(5).fill([3]));
    assert.deepEqual(crea.waits, [1, 2, 3, 4]);

    crea = scripted([job('failed', { message: 'Timeline 9 does not exist', final: true })]);
    assert.equal((await awaitExport(crea.transport, target, choice, polls)).state, 'failed');
    assert.equal(crea.sent.length, 1, 'a final refusal is not asked again');

    crea = scripted([new Error('Crea answered 403: role')]);
    await assert.rejects(awaitExport(crea.transport, target, choice, polls), /403/);
    assert.equal(exportJobOf(job('failed', { final: true })).final, true);
    assert.throws(() => exportJobOf({ state: 'done' }), /unknown shape/);
});

/** An entry folder inside the working directory (the bot's paths are confined to it), with a recording repository. */
async function entryRepository(t: TestContext, hasEntry = true) {
    const folder = await fs.mkdtemp(path.join(process.cwd(), '.test-crea-entry-'));
    t.after(() => fs.rm(folder, { recursive: true, force: true }));
    const commits: { message: string; paths: string[] }[] = [];
    let locked = 0;
    const repository: CopyRepository = {
        withLock: async work => { locked += 1; try { return await work(); } finally { locked -= 1; } },
        entryOf: async submission => { assert.equal(locked, 1, 'the entry is found under the lock'); return hasEntry && submission === target.submission ? { folder, code: 'LC001' } : null; },
        commitAndPush: async (message, paths) => { assert.equal(locked, 1, 'the commit is made under the lock'); commits.push({ message, paths }); return true; },
    };
    return { folder, commits, repository };
}

test('the copy lands in the entry\'s crea folder in one commit, and a republish replaces it', async (t) => {
    const { folder, commits, repository } = await entryRepository(t);
    assert.equal(await commitCopy(repository, target.submission, { zip: Buffer.from('first'), index: { format: 'crea-index/1', n: 1 } }), true);
    assert.equal(await commitCopy(repository, target.submission, { zip: Buffer.from('second'), index: { format: 'crea-index/1', n: 2 } }), true);
    const zip = path.join(folder, CREA_FOLDER, CREA_SESSION_FILE), index = path.join(folder, CREA_FOLDER, CREA_INDEX_FILE);
    assert.equal(await fs.readFile(zip, 'utf8'), 'second');
    assert.deepEqual(JSON.parse(await fs.readFile(index, 'utf8')), { format: 'crea-index/1', n: 2 });
    assert.deepEqual(commits.map(c => [c.message, c.paths]), Array(2).fill(['LC001: the tested Crea session', [zip, index]]));
    assert.deepEqual((await fs.readdir(path.join(folder, CREA_FOLDER))).sort(), [CREA_INDEX_FILE, CREA_SESSION_FILE], 'no temporary files are left');
});

test('the whole copy: export, fetch both parts, commit; nothing is committed when the export fails or the entry is gone', async (t) => {
    const { folder, commits, repository } = await entryRepository(t);
    const crea = scripted([job('done', { leftOut: [3], needed: [] }), { format: 'crea-index/1' }], Buffer.from('the session'));
    assert.match(await copyToArchive(crea.transport, target, choice, repository, []), /committed/);
    assert.deepEqual(crea.sent.map(m => [m.kind, m.part ?? null]), [['export', null], ['exportFetch', 'zip'], ['exportFetch', 'index']]);
    assert.equal(await fs.readFile(path.join(folder, CREA_FOLDER, CREA_SESSION_FILE), 'utf8'), 'the session');
    assert.equal(commits.length, 1);

    const failing = scripted([job('failed', { message: 'Leaving out every timeline publishes nothing', final: true })]);
    assert.match(await copyToArchive(failing.transport, target, choice, repository, []), /not made: Leaving out every timeline/);
    const gone = await entryRepository(t, false);
    const late = scripted([job('done'), { format: 'crea-index/1' }]);
    assert.match(await copyToArchive(late.transport, target, choice, gone.repository, []), /no published entry/);
    assert.equal(gone.commits.length, 0);
    assert.equal(commits.length, 1);
});

test('the review list shows suggested leave-outs first, at most 25, each with its owner and reason', () => {
    const draft = pruneAnswerOf(ready);
    assert.equal(draft.state, 'ready');
    if (draft.state !== 'ready') return;
    assert.deepEqual(listedTimelines(draft.draft).shown.map(t => t.branch), [3, 0]);
    assert.deepEqual(timelineOption(draft.draft, 3), { label: 'scratch', description: 'by Alice · an abandoned try' });
    assert.deepEqual(timelineOption(draft.draft, 0), { label: 'main', description: 'the device' });
    const many = { ...draft.draft, timelines: Array.from({ length: 30 }, (_, branch) => ({ branch, owner: null, ownerName: null, name: null, parent: null })), leaveOut: [{ branch: 29, reason: '' }], keep: [] };
    const listed = listedTimelines(many);
    assert.equal(listed.shown.length, 25);
    assert.equal(listed.shown[0].branch, 29);
    assert.equal(listed.hidden, 5);
    assert.equal(timelineOption(many, 7).label, 'Timeline 7');
});

test("stopping a Crea copy interrupts backoff immediately and never retries a user cancellation", async () => {
    const { fakeGuild } = await import("../testing/FakeGuild.js");
    const { Job, JobStopped } = await import("../staff/Jobs.js");
    const { trackedTransport, CREA_TRANSPORT } = await import("./CreaPublish.js");
    const holder = fakeGuild();
    const active = new Job(holder, { kind: "Copy" });
    const channel = scripted([job("running"), job("done")]);
    let entered!: () => void;
    const waiting = new Promise<void>(resolve => { entered = resolve; });
    const transport = trackedTransport({
        ...channel.transport,
        sleep: async (ms, signal) => {
            entered();
            await CREA_TRANSPORT.sleep(ms, signal);
        },
    }, active);
    const copy = copyToArchive(transport, target, choice, {} as CopyRepository, [300_000]);
    await waiting;
    active.stop();
    await assert.rejects(copy, JobStopped);
    assert.deepEqual(channel.sent.map(m => m.kind), ["export"]);
    active.finish();
});

test("the background copy has a separate lifetime from publication and stops before the index or repository write", async () => {
    const { fakeGuild } = await import("../testing/FakeGuild.js");
    const { listJobs, withJob } = await import("../staff/Jobs.js");
    const { GuildConfigs } = await import("../config/GuildConfigs.js");
    const { SubmissionConfigs } = await import("../submissions/SubmissionConfigs.js");
    const { SubmissionStatus } = await import("../submissions/SubmissionStatus.js");
    const { copyCreaSessionLater } = await import("./CreaPublishing.js");
    const holder = fakeGuild([], target.archive);
    holder.getConfigManager().setConfig(GuildConfigs.CREA_FEATURES, ["testWithCrea", "publishToCrea"]);
    const config = holder.getBotState();
    config.setConfig(SubmissionConfigs.CREA_PUBLISH, choice);
    config.setConfig(SubmissionConfigs.STATUS, SubmissionStatus.ACCEPTED);
    const submission = { getId: () => target.submission, getConfigManager: () => config };
    let writes = 0;
    Object.assign(holder, {
        getGuild: () => ({ id: target.archive }), getBot: () => ({ getCreaGrantKey: () => key }),
        getRepositoryManager: () => ({ withRepoLock: () => { writes++; } }),
        getSubmissionsManager: () => ({ cachedSubmission: () => submission }),
    });
    const channel = scripted([job("done"), {}]);
    let release!: () => void, entered!: () => void;
    const waiting = new Promise<void>(resolve => { entered = resolve; });
    const paused = new Promise<void>(resolve => { release = resolve; });
    await withJob(holder, { kind: "Publish", atomic: true }, async () => {
        copyCreaSessionLater(holder, submission as never, {
            ...channel.transport, fetchFile: async (_message, signal) => {
                entered();
                await paused;
                assert.ok(signal?.aborted);
                return Buffer.from("uncommitted");
            },
        });
    });
    await waiting;
    const jobs = listJobs(holder);
    assert.equal(jobs.length, 1);
    const copy = jobs[0];
    assert.equal(copy.info.owner, editor.by);
    assert.equal(copy.info.channel, target.submission);
    assert.equal(copy.cancelMode, "now");
    assert.match(copy.stage, /Downloading/);
    copy.stop();
    release();
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.equal(copy.status, "cancelled");
    assert.equal(writes, 0);
    assert.deepEqual(channel.sent.map(m => m.kind), ["export"]);
});

test("a Crea review opened privately can confirm once and cannot apply a changed selection or lost role", async () => {
    const { fakeGuild } = await import("../testing/FakeGuild.js");
    const { GuildConfigs } = await import("../config/GuildConfigs.js");
    const { SubmissionConfigs } = await import("../submissions/SubmissionConfigs.js");
    const { reviewCreaPublish } = await import("./CreaPublishReview.js");
    for (const action of ["confirm", "stale", "lostRole"]) {
        const holder = fakeGuild([], target.archive);
        holder.getConfigManager().setConfig(GuildConfigs.CREA_FEATURES, ["testWithCrea", "publishToCrea"]);
        holder.getConfigManager().setConfig(GuildConfigs.EDITOR_ROLE_IDS, ["editor"]);
        Object.assign(holder, { getGuild: () => ({ id: target.archive }), getBot: () => ({ getCreaGrantKey: () => key }) });
        const config = holder.getBotState();
        const submission = { getId: () => target.submission, getConfigManager: () => config, save: async () => {},
            run: (work: () => Promise<unknown>) => work() };
        const { transport, sent } = scripted([ready, job("queued")]);
        let handler!: (component: unknown) => Promise<void>;
        let id = "", stopped = false, valid = true;
        const replies: string[] = [];
        const collector = {
            on: (event: string, fn: typeof handler) => { if (event === "collect") handler = fn; },
            stop: () => { stopped = true; },
        };
        const member = { roles: { cache: new Set(["editor"]) }, displayName: "Alice" };
        const interaction = {
            member, user: { id: "1500000000000000007" }, guildId: target.archive, memberPermissions: { has: () => false },
            inGuild: () => true, inCachedGuild: () => true, deferred: true,
            editReply: async (value: { content: string; components?: unknown[] }) => {
                replies.push(value.content);
                if (!id) id = JSON.stringify(value.components).match(/creaPublish~[a-f0-9]+~confirm/)?.[0] ?? "";
                return { createMessageComponentCollector: () => collector };
            },
        };
        await reviewCreaPublish(holder, interaction as never, submission as never, transport,
            async () => { if (!valid) throw new Error("stale"); });
        assert.ok(id);
        assert.equal(config.getConfig(SubmissionConfigs.CREA_PUBLISH), null);
        if (action === "lostRole") member.roles.cache.clear();
        if (action === "stale") valid = false;
        await handler({
            ...interaction, customId: id, isButton: () => true, deferUpdate: async () => {},
            update: interaction.editReply,
        });
        assert.equal(stopped, true);
        await handler({ ...interaction, customId: id, isButton: () => true, deferUpdate: async () => {} });
        if (action === "confirm") {
            assert.deepEqual(config.getConfig(SubmissionConfigs.CREA_PUBLISH)?.leaveOut, [3]);
            assert.equal(config.getConfig(SubmissionConfigs.CREA_PUBLISH)?.role, "editor");
            assert.deepEqual(sent.map(item => item.kind), ["prune", "export"]);
        } else {
            assert.equal(config.getConfig(SubmissionConfigs.CREA_PUBLISH), null);
            assert.deepEqual(sent.map(item => item.kind), ["prune"]);
            assert.match(replies.at(-1)!, /[Nn]o timelines were confirmed/);
        }
    }
});

test("editor timeline pages retain selections, require a separate live confirmation and leave published choices independent", async () => {
    const { fakeGuild } = await import("../testing/FakeGuild.js");
    const { GuildConfigs } = await import("../config/GuildConfigs.js");
    const { SubmissionConfigs: C } = await import("../submissions/SubmissionConfigs.js");
    const { reviewCreaPublish } = await import("./CreaPublishReview.js");
    const timelines = Array.from({length: 29}, (_, branch) => ({branch, parent: branch ? 0 : null, name: "Test " + branch}));
    const version = "e".repeat(64);
    for (const mode of ["publish", "fold", "unfold", "changed", "refused", "cancel"] as const) {
        const holder = fakeGuild([], target.archive);
        holder.getConfigManager().setConfig(GuildConfigs.CREA_FEATURES, ["testWithCrea", "publishToCrea"]);
        holder.getConfigManager().setConfig(GuildConfigs.EDITOR_ROLE_IDS, ["editor"]);
        Object.assign(holder, {getGuild: () => ({id: target.archive}), getBot: () => ({getCreaGrantKey: () => key})});
        const config = holder.getBotState();
        const saved = {...choice, leaveOut: [1]};
        config.setConfig(C.CREA_PUBLISH, saved);
        const submission = {getId: () => target.submission, getConfigManager: () => config, save: async () => {},
            run: (work: () => Promise<unknown>) => work()};
        const {transport, sent} = scripted([{version, timelines, folded: mode === "unfold" ? [3] : []},
            mode === "refused" ? new Error("Crea answered 409") : mode === "publish" ? job("queued") : {ok: true, folded: mode === "unfold" ? [] : [3, 28]}]);
        let collect!: (input: unknown) => Promise<void>;
        let response = "", valid = true;
        const interaction = {
            guildId: target.archive, member: {roles: {cache: new Set(["editor"])}, displayName: "Alice"},
            user: {id: editor.by}, memberPermissions: {has: () => false}, inGuild: () => true, inCachedGuild: () => true,
            deferred: true, editReply: async (v: unknown) => {
                response = JSON.stringify(v);
                return {createMessageComponentCollector: () => ({on: (event: string, fn: typeof collect) => {
                    if (event === "collect") collect = fn;
                }, stop: () => {}})};
            },
        };
        const buttonId = (name: string) => {
            const id = response.match(new RegExp("creaPublish~[a-f0-9]+~" + name))?.[0];
            assert.ok(id, name + " missing from " + response.slice(0, 200));
            return id;
        };
        const press = (name: string, values?: string[], customId = buttonId(name)) => collect({
            ...interaction, customId, values, isStringSelectMenu: () => !!values, isButton: () => !values,
            deferUpdate: async () => {}, update: interaction.editReply,
        });
        const publish = mode === "publish" || mode === "refused";
        await reviewCreaPublish(holder, interaction as never, submission as never, transport, async () => {
            if (!valid) throw new Error("changed");
        }, {mode: publish ? "publish" : mode === "unfold" ? "unfold" : "fold", timeline: 3});
        assert.match(response, /#3/);
        assert.deepEqual(sent.map(row => row.kind), ["reviewSession"]);
        if (mode !== "unfold") {
            const early = buttonId("confirm");
            await press("next");
            await press("leave", ["28"]);
            await press("prev");
            assert.match(response, /#3, #28/);
            await press("confirm", undefined, early);
            assert.equal(sent.length, 1);
        }
        await press("confirm");
        if (!publish) {
            assert.match(response, /Confirm live/);
            assert.equal(sent.length, 1);
            if (mode === "changed") valid = false;
            if (mode === "cancel") await press("cancel");
            else await press("apply");
        }
        const applied = mode !== "changed" && mode !== "cancel";
        if (applied) assert.equal(sent[1].expected, version);
        if (!applied) assert.equal(sent.length, 1);
        if (mode === "publish") {
            assert.deepEqual(sent[1].leaveOut, [1, 3, 28]);
            assert.deepEqual(config.getConfig(C.CREA_PUBLISH)?.leaveOut, [1, 3, 28]);
        } else assert.deepEqual(config.getConfig(C.CREA_PUBLISH), saved);
        if (mode === "fold" || mode === "unfold") {
            assert.equal(sent[1].kind, "setTimelines");
            assert.equal(sent[1].folded, mode === "fold");
            assert.deepEqual(sent[1].branches, mode === "fold" ? [3, 28] : [3]);
        }
    }
});
