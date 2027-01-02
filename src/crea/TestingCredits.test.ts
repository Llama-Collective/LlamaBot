import "../testing/nativeStubs.js";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { createHash, generateKeyPairSync, verify } from "node:crypto";
import { test } from "node:test";
import type { APIEmbed, ButtonInteraction } from "discord.js";
import { ConfigManager } from "../config/ConfigManager.js";
import { GuildConfigs } from "../config/GuildConfigs.js";
import type { Submission } from "../submissions/Submission.js";
import type { Attachment } from "../submissions/Attachment.js";
import { SubmissionConfigs as C } from "../submissions/SubmissionConfigs.js";
import { SubmissionStatus } from "../submissions/SubmissionStatus.js";
import { fakeGuild } from "../testing/FakeGuild.js";
import { screenText } from "../testing/ScreenText.js";

const { cachedTestingCredits, creditLine, creditsOf, refreshTestingCredits } = await import("./TestingCredits.js");
const { TestWithCreaButton } = await import("../components/buttons/TestWithCreaButton.js");
const { refreshCreaRecord, cachedFinding, restoreTestingPanels } = await import("./CreaRecord.js");
const { privateKey, publicKey } = generateKeyPairSync("ed25519");
const room = "150000000000000001", author = "150000000000000002";
const shared = { state: "open", submission: 31.75 } as const;

/** Exercise the outer record refresh while leaving the queued Discord panel redraw to its own tests. */
function withoutPanelRedraw() {
    let inside = false;
    return async (task: () => Promise<void>) => {
        if (inside) return;
        inside = true;
        try { await task(); } finally { inside = false; }
    };
}

function fixture() {
    const holder = fakeGuild();
    const cfg = new ConfigManager("credits-never-written.json");
    holder.getConfigManager().setConfig(GuildConfigs.CREA_FEATURES, ["testWithCrea"]);
    cfg.setConfig(C.STATUS, SubmissionStatus.NEED_ENDORSEMENT);
    const submission = {
        getId: () => room,
        getConfigManager: () => cfg,
        getGuildHolder: () => holder,
        getSubmissionChannel: async () => null,
        getRevisionsManager: () => ({ getCurrentRevision: () => ({ id: "150000000000000003" }) }),
    } as unknown as Submission;
    Object.assign(holder, {
        getBot: () => ({ getCreaGrantKey: () => privateKey }),
        getGuild: () => ({ id: holder.getGuildId() }),
        getSubmissionsManager: () => ({ getSubmission: async () => submission }),
    });
    return { holder, submission, cfg };
}

test("the checklist shortcut needs a draft and either a testable selection or an existing session", () => {
    const shown = TestWithCreaButton.onChecklist;
    const { ACCEPTED, REJECTED, RETRACTED, WAITING } = SubmissionStatus;
    const files = (name: string, canDownload = true) => [{ name, canDownload }] as Attachment[];
    assert.ok(!shown(WAITING, true, false, null));
    assert.ok(!shown(WAITING, true, false, files("notes.txt")));
    assert.ok(!shown(WAITING, true, false, files("external.schem", false)));
    assert.ok(!shown(WAITING, false, true, files("example.litematic")));
    assert.ok(!shown(REJECTED, true, true, files("example.litematic")));
    assert.ok(!shown(RETRACTED, true, true, files("example.litematic")));
    assert.ok(shown(WAITING, true, true, []));
    for (const name of ["test.schem", "test.schematic", "test.LITEMATIC", "test.nbt", "test.json", "test.crea.zip"])
        assert.ok(shown(ACCEPTED, true, false, files(name)), name);
});

test("credit labels distinguish an empty pool, a freeze and an unavailable balance", () => {
    assert.equal(creditLine(shared), "31.75 credits left");
    assert.equal(creditLine({ ...shared, submission: 200 }), "200 credits left");
    assert.equal(creditLine({ ...shared, submission: 0 }), "0 credits left");
    assert.equal(creditLine({ ...shared, submission: 1 }), "1 credit left");
    assert.equal(creditLine({ ...shared, submission: 1.25 }), "1.25 credits left");
    assert.equal(creditLine({ ...shared, submission: 1.001 }), "1 credit left");
    assert.match(creditLine({ state: "frozen" }), /paused/);
    assert.match(creditLine({ state: "disabled" }), /No AI budget/);
    assert.match(creditLine(null), /unavailable/);
    assert.equal(creditLine(undefined), "");
    for (const value of [null, {}, { ...shared, submission: Infinity },
        { ...shared, submission: -1 }, { ...shared, submission: NaN }, { ...shared, submission: "10" }]) {
        assert.equal(creditsOf(value), null);
    }
    assert.deepEqual(creditsOf({ ...shared, personal: 100, archive: 12345.67 }), shared);
    assert.deepEqual(creditsOf({ ...shared, state: "closed" }), { state: "closed" });
});

test("restart restores active and published test panels without re-queueing published reviews", async t => {
    const { holder, cfg, submission } = fixture();
    const folder = await fs.mkdtemp(path.join(process.cwd(), ".test-panels-"));
    t.after(() => fs.rm(folder, { recursive: true, force: true }));
    const saved = { id: "AAAAAAAAAAAAAAAAAAAAAA", people: 1, timelines: 1, conversations: 0, lastActivity: 10 };
    const ids = [room, author, "150000000000000003", "150000000000000004"];
    cfg.setConfig(C.STATUS_MESSAGE_ID, "150000000000000009");
    cfg.setConfig(C.CREA_RECORD, saved);
    cfg.setConfig(C.CREA_FINDINGS_SEEN, []);
    for (const id of ids) {
        const dir = path.join(folder, "submissions", id);
        await fs.mkdir(dir, { recursive: true });
        await fs.writeFile(path.join(dir, "submission.json"), JSON.stringify({
            [C.STATUS.id]: id === author ? SubmissionStatus.ACCEPTED : SubmissionStatus.NEED_ENDORSEMENT,
            [C.CREA_RECORD.id]: id === ids[2] ? null : saved,
            [C.STATUS_MESSAGE_ID.id]: id === ids[3] ? "" : "150000000000000009",
        }));
    }
    const requests: string[] = [];
    Object.assign(holder, {
        getGuildFolder: () => folder,
        getSubmissionsManager: () => ({
            getSubmissionsList: async () => ids, cachedSubmission: () => null,
            getSubmission: async (id: string) => id === room ? submission : null,
        }),
    });
    let draws = 0;
    Object.assign(submission, {
        run: (task: () => Promise<void>) => task(),
        getSubmissionChannel: async () => { draws++; return null; },
        save: async () => assert.fail("An unchanged test record should not be rewritten"),
    });
    t.mock.method(globalThis, "fetch", async (_url: string, init: RequestInit) => {
        const payload = JSON.parse(String(init.body)).message.split(".")[1];
        const data = JSON.parse(Buffer.from(payload, "base64url").toString());
        requests.push(data.kind + "/" + data.submission);
        return Response.json(data.kind === "balance" ? shared : { recordId: saved.id, summary: saved });
    });
    holder.getConfigManager().setConfig(GuildConfigs.CREA_FEATURES, []);
    await restoreTestingPanels(holder);
    assert.deepEqual(requests, []);
    holder.getConfigManager().setConfig(GuildConfigs.CREA_FEATURES, ["testWithCrea"]);
    const { openSubmissions } = await import("../review/OpenSubmissions.js");
    assert.deepEqual((await openSubmissions(holder)).map(s => s.id), [room, ids[2], ids[3]]);
    assert.deepEqual((await openSubmissions(holder, {testing: "watch"})).map(s => s.id), [room, author, ids[3]]);
    await restoreTestingPanels(holder);
    await refreshTestingCredits(submission);
    await import("../submissions/sections/LastLooked.js");
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(requests, ["record/" + room, "balance/" + room, "record/" + author]);
    assert.equal(draws, 0);
    assert.equal(cachedTestingCredits(submission)?.state, "open");
});

test("the public evidence is refreshed once per submission, never saved as draft data, and disappears after a hide", async (t) => {
    const { holder, submission, cfg } = fixture();
    let writes = 0, draws = 0, reads = 0, hidden = false, now = Date.now();
    t.mock.method(Date, "now", () => now);
    Object.assign(submission, {
        run: (task: () => Promise<void>) => task(),
        save: async () => { writes++; },
        getSubmissionChannel: async () => { draws++; return null; },
        statusUpdated: () => assert.fail("No lifecycle event or notifications"),
    });
    const finding = { conversation: "test-id", at: now, tried: "Toggled lever", observed: "Lit lamp", next: "Try again",
        revision: "150000000000000003", tester: "Alex" };
    t.mock.method(globalThis, "fetch", async (_url: string, init: RequestInit) => {
        const [, payload] = JSON.parse(String(init.body)).message.split(".");
        if (JSON.parse(Buffer.from(payload, "base64url").toString()).kind === "balance") return Response.json(shared);
        reads++;
        return Response.json({ recordId: "AAAAAAAAAAAAAAAAAAAAAA", summary: {
            people: 1, conversations: hidden ? 0 : 1, timelines: 1, lastActivity: now, latest: hidden ? undefined : finding,
        } });
    });
    const refresh = () => refreshCreaRecord(holder, room);
    await Promise.all([refresh(), refresh(), refresh()]);
    await refresh();
    const saved = cfg.getConfig(C.CREA_RECORD)!;
    assert.deepEqual([writes, reads, draws], [1, 1, 1]);
    assert.equal(saved.timelines, 1);
    assert.ok(!JSON.stringify(saved).includes("Lit lamp"));
    assert.deepEqual(cachedFinding(submission, saved), finding);
    now += 16_000;
    hidden = true;
    await refresh();
    assert.equal(cachedFinding(submission, saved), undefined);
    assert.deepEqual([writes, reads, draws], [2, 2, 2]);
});

test("one signed, read-only inquiry per submission, with no personal, revision or testing credentials", async (t) => {
    const { holder, submission } = fixture();
    const send = t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
        assert.match(url, /\/grants\/message$/);
        assert.ok(init.signal);
        const [version, payload, signature] = JSON.parse(String(init.body)).message.split(".");
        assert.equal(version, "m1");
        assert.ok(verify(null, Buffer.from(version + "." + payload), publicKey, Buffer.from(signature, "base64url")));
        const request = JSON.parse(Buffer.from(payload, "base64url").toString());
        assert.deepEqual(Object.keys(request).sort(), ["archive", "iat", "jti", "kind", "submission"]);
        assert.equal(request.archive, holder.getGuildId());
        assert.equal(request.submission, room);
        assert.equal(request.kind, "balance");
        return Response.json(shared);
    });
    assert.deepEqual(await Promise.all([refreshTestingCredits(submission), refreshTestingCredits(submission)]), [shared, shared]);
    assert.deepEqual(cachedTestingCredits(submission), shared);
    assert.deepEqual(await refreshTestingCredits(submission), shared);
    assert.equal(send.mock.callCount(), 1);
    await refreshTestingCredits(fixture().submission);
    assert.equal(send.mock.callCount(), 2);
});

test("no lookups before a draft, with testing disabled, or after rejection", async (t) => {
    const send = t.mock.method(globalThis, "fetch", async () => Response.json(shared));
    const { holder, submission, cfg } = fixture();
    holder.getConfigManager().setConfig(GuildConfigs.CREA_FEATURES, []);
    await refreshTestingCredits(submission);
    holder.getConfigManager().setConfig(GuildConfigs.CREA_FEATURES, ["testWithCrea"]);
    cfg.setConfig(C.STATUS, SubmissionStatus.REJECTED);
    await refreshTestingCredits(submission);
    cfg.setConfig(C.STATUS, SubmissionStatus.NEW);
    Object.assign(submission, { getRevisionsManager: () => ({ getCurrentRevision: () => null }) });
    await refreshTestingCredits(submission);
    assert.equal(send.mock.callCount(), 0);
});

test("a confirmed pool change beats an older reply and outages do not become zero credit or retry storms", async (t) => {
    const { submission } = fixture();
    const slow = Promise.withResolvers<Response>();
    let count = 0;
    t.mock.method(globalThis, "fetch", async () => {
        if (++count === 1) return slow.promise;
        if (count === 2) return Response.json({ state: "frozen" });
        throw new Error("offline");
    });
    const pending = refreshTestingCredits(submission);
    assert.deepEqual(await refreshTestingCredits(submission, true), { state: "frozen" });
    slow.resolve(Response.json(shared));
    assert.deepEqual(await pending, { state: "frozen" });
    assert.deepEqual(cachedTestingCredits(submission), { state: "frozen" });
    assert.equal(await refreshTestingCredits(submission, true), null);
    assert.equal(await refreshTestingCredits(submission), null);
    assert.equal(count, 3);
});

for (const staff of [false, true]) {
    test(`the ${staff ? "staff" : "author"} link is immediate and only its private credit line updates later`, async (t) => {
        const { holder, submission } = fixture();
        const slow = Promise.withResolvers<Response>();
        Object.assign(submission, { getFolderPath: () => "test-folder" });
        t.mock.method(globalThis, "fetch", () => slow.promise);
        const sent: unknown[] = [];
        const avatar = `https://cdn.discordapp.com/avatars/${author}/${"1".repeat(32)}.webp?size=64`;
        const memberAvatar = `https://cdn.discordapp.com/guilds/${holder.getGuildId()}/users/${author}/avatars/${"2".repeat(32)}.webp?size=64`;
        const user = { id: author, username: "Tester", displayName: "Tester", displayAvatarURL: () => avatar };
        let saves = 0;
        Object.assign(submission, { save: async () => { assert.ok(sent.length); saves++; } });
        const interaction = {
            channelId: room, user, member: { user, roles: { cache: new Map() }, displayAvatarURL: () => memberAvatar },
            inCachedGuild: () => staff, inGuild: () => true, memberPermissions: { has: () => staff },
            channel: { ownerId: author, isThread: () => true },
            reply: async (message: unknown) => sent.push(message),
            editReply: async (message: unknown) => sent.push(message),
        } as unknown as ButtonInteraction;
        await new TestWithCreaButton(async folder => folder).execute(holder, interaction);
        assert.equal(sent.length, 1);
        assert.match(screenText(sent[0]), /Personal link/);
        assert.equal(saves, 1);
        assert.deepEqual(submission.getConfigManager().getConfig(C.CREA_AVATARS), { [author]: staff ? memberAvatar : avatar });
        assert.doesNotMatch(JSON.stringify(sent[0]), /cdn\.discordapp\.com/);
        slow.resolve(Response.json({ ...shared, archive: 12345.67 }));
        await refreshTestingCredits(submission);
        await new Promise((resolve) => setImmediate(resolve));
        assert.equal(sent.length, 2);
        const link = (message: unknown) => JSON.stringify(message).match(/#grant=[\w.-]+/)?.[0];
        assert.ok(link(sent[0]) && link(sent[0]) === link(sent[1]));
        const text = screenText(sent[1]);
        assert.match(text, /-# 31\.75 credits left/);
        assert.doesNotMatch(text, /12,345|12345|in this archive|left for this submission| AI credits/);
        const grant = JSON.parse(Buffer.from(link(sent[0])!.split(".")[1]!, "base64url").toString());
        assert.ok(!("avatar" in grant));
        await new TestWithCreaButton(async folder => folder).execute(holder, interaction);
        assert.equal(saves, 1, "the same avatar needs no second write");
    });
}

test("saved findings refresh immediately and announce once across repeated reads, including multiple findings", async t => {
    const { holder, cfg, submission } = fixture();
    cfg.setConfig(C.STATUS_MESSAGE_ID, "150000000000000009");
    cfg.setConfig(C.CREA_FINDINGS_SEEN, []);
    const sent: { embeds: APIEmbed[]; nonce: string; allowedMentions: unknown }[] = [];
    const thread = { archived: false, locked: false, isSendable: () => true, send: async (options: typeof sent[number]) => { sent.push(options); } };
    Object.assign(submission, { run: withoutPanelRedraw(), save: async () => {}, getSubmissionChannel: async () => thread });
    const at = Date.now();
    const finding = { conversation: "conv_test", at, tried: "Toggled lever", observed: "Lit lamp", outcome: "pass", revision: "150000000000000003", tester: "Alex" };
    let latest: typeof finding[] = [];
    t.mock.method(globalThis, "fetch", async (_url: string, init: RequestInit) => {
        const data = JSON.parse(Buffer.from(JSON.parse(String(init.body)).message.split(".")[1], "base64url").toString());
        return Response.json(data.kind === "balance" ? shared : { recordId: "AAAAAAAAAAAAAAAAAAAAAA", summary: { people: 1, conversations: 1, lastActivity: at, latest: latest[0], recent: latest } });
    });
    await refreshCreaRecord(holder, room);
    latest = [{ ...finding, at: at + 2, observed: "Wrong setup", outcome: "invalid" }, { ...finding, at: at + 1, observed: "Lamp went dark", outcome: "fail" }, finding];
    await refreshCreaRecord(holder, room, true);
    assert.equal(sent.length, 2);
    assert.equal(sent[0]?.embeds[0]?.title, "Crea finding · Pass");
    assert.equal(sent[1]?.embeds[0]?.title, "Crea finding · Fail");
    assert.ok(JSON.stringify(sent[0]?.embeds).includes("Lit lamp"));
    assert.ok(JSON.stringify(sent[1]?.embeds).includes("Lamp went dark"));
    assert.ok(JSON.stringify(sent[1]?.embeds).includes("c=conv_test"));
    assert.notEqual(sent[0]?.nonce, sent[1]?.nonce);
    assert.deepEqual(sent[0]?.allowedMentions, { parse: [] });
    assert.equal(cfg.getConfig(C.CREA_FINDINGS_SEEN)?.length, 3);
    await refreshCreaRecord(holder, room, true);
    assert.equal(sent.length, 2);
});

test("a replacement and restoration amend the original evidence embed without a new post or ping", async t => {
    const { holder, cfg, submission } = fixture();
    const file = { id: "150000000000000004", name: "lamp.litematic", hash: "1".repeat(64) };
    const replacement = { ...file, hash: "2".repeat(64) };
    cfg.setConfig(C.ATTACHMENTS, [file as Attachment]);
    cfg.setConfig(C.STATUS_MESSAGE_ID, "150000000000000009");
    cfg.setConfig(C.CREA_FINDINGS_SEEN, []);
    const bot = "150000000000000005";
    const sent: APIEmbed[] = [], edits: APIEmbed[] = [];
    const message = { id: "150000000000000006", channelId: room, author: { id: bot }, webhookId: null, embeds: [] as APIEmbed[],
        edit: async (options: {embeds: APIEmbed[]; allowedMentions: unknown}) => {
            assert.deepEqual(options.allowedMentions, { parse: [] });
            message.embeds = options.embeds;
            edits.push(message.embeds[0]);
        } };
    const thread = { id: room, client: { user: { id: bot } }, permissionsFor: () => ({ has: () => true }),
        archived: false, locked: false, isSendable: () => true,
        send: async (options: {embeds: APIEmbed[]}) => { message.embeds = options.embeds; sent.push(options.embeds[0]); return message; },
        messages: { fetch: async (query: { message: string }) => query.message === message.id ? message : null } };
    Object.assign(submission, { run: withoutPanelRedraw(), save: async () => {}, getSubmissionChannel: async () => thread });
    const latest = { conversation: "lamp", at: Date.now(), tried: "Used lever", observed: "Lamp lit", tester: "Ava",
        revision: "150000000000000003", outcome: "pass", files: [{...file, changed: false}] };
    let outsideWindow = false;
    const focused: string[] = [];
    t.mock.method(globalThis, "fetch", async (_url: string, init: RequestInit) => {
        const data = JSON.parse(Buffer.from(JSON.parse(String(init.body)).message.split(".")[1], "base64url").toString());
        if (data.finding) focused.push(data.finding);
        return Response.json(data.kind === "balance" ? shared : { recordId: "A".repeat(22), summary: {
            people: 1, conversations: 1, lastActivity: latest.at, latest, recent: outsideWindow && !data.finding ? [] : [latest],
        } });
    });
    const refresh = () => refreshCreaRecord(holder, room, true);
    await refresh();
    assert.equal(sent[0].title, "Crea finding · Pass");
    assert.equal(sent[0].thumbnail?.url, "attachment://llamabot-icon-testPass.png");
    cfg.setConfig(C.ATTACHMENTS, [replacement as Attachment]);
    message.author.id = "someone-else";
    await refresh();
    assert.equal(edits.length, 0);
    message.author.id = bot;
    await refresh();
    await refresh();
    assert.equal(edits.length, 1);
    assert.match(edits[0].title!, /Potentially outdated/);
    assert.equal(edits[0].thumbnail?.url, "attachment://llamabot-icon-outdated.png");
    cfg.setConfig(C.ATTACHMENTS, [file as Attachment]);
    await refresh();
    assert.equal(edits[1].title, "Crea finding · Pass");
    assert.equal(sent.length, 1);
    assert.deepEqual(edits[1], sent[0]);
    const decision = latest as typeof latest & {excluded?: {by: string; at: number}};
    decision.excluded = {by: "Editor", at: latest.at + 50};
    await refresh();
    await refresh();
    assert.equal(edits[2]?.title, "Crea finding · Pass · Excluded");
    assert.match(edits[2]?.fields?.find(row => row.name === "In history")?.value ?? "", /Editor/);
    assert.equal(cachedFinding(submission, cfg.getConfig(C.CREA_RECORD)!), undefined);
    delete decision.excluded;
    outsideWindow = true;
    cfg.setConfig(C.CREA_FINDINGS_SEEN, []);
    const [receipt] = Object.keys(cfg.getConfig(C.CREA_FINDING_NOTICES));
    const {refreshFindingDecision} = await import("./CreaRecord.js");
    await refreshFindingDecision(submission, receipt);
    assert.deepEqual(focused, [receipt]);
    assert.equal(edits.length, 4);
    assert.deepEqual(edits[3], sent[0]);
    assert.equal(sent.length, 1);
});

test("a corrected mixed outcome amends its own notice once and only posts the new result", async t => {
    const { holder, cfg, submission } = fixture();
    cfg.setConfig(C.STATUS_MESSAGE_ID, "150000000000000009");
    cfg.setConfig(C.CREA_FINDINGS_SEEN, []);
    const bot = "150000000000000005";
    const posted: APIEmbed[] = [], edited: APIEmbed[] = [];
    const original = { id: "150000000000000006", channelId: room, author: { id: bot }, webhookId: null, embeds: [] as APIEmbed[],
        edit: async ({embeds, allowedMentions}: {embeds: APIEmbed[]; allowedMentions: unknown}) => {
            assert.deepEqual(allowedMentions, { parse: [] });
            original.embeds = embeds;
            edited.push(embeds[0]);
        } };
    const thread = { id: room, client: { user: { id: bot } }, archived: false, locked: false, isSendable: () => true,
        send: async ({embeds}: {embeds: APIEmbed[]}) => {
            posted.push(embeds[0]);
            if (posted.length > 1) return { id: "150000000000000007" };
            original.embeds = embeds;
            return original;
        },
        messages: { fetch: async ({message}: {message: string}) => message === original.id ? original : null } };
    Object.assign(submission, { run: withoutPanelRedraw(), save: async () => {}, getSubmissionChannel: async () => thread });
    const mixed = { conversation: "lamp", at: Date.now(), tried: "Both sides", observed: "One side lit", tester: "Ava",
        revision: "150000000000000003", outcome: "mixed" };
    const pass = { ...mixed, at: mixed.at + 2, outcome: "pass", observed: "Both sides lit" };
    const supersededBy = { conversation: pass.conversation, at: pass.at };
    const invalid = { ...mixed, at: mixed.at + 1, outcome: "invalid", supersededBy };
    let corrected = false;
    t.mock.method(globalThis, "fetch", async (_url: string, init: RequestInit) => {
        const data = JSON.parse(Buffer.from(JSON.parse(String(init.body)).message.split(".")[1], "base64url").toString());
        const recent = corrected ? [pass, invalid, { ...mixed, supersededBy }] : [mixed];
        return Response.json(data.kind === "balance" ? shared : { recordId: "A".repeat(22), summary: {
            people: 1, conversations: 1, lastActivity: recent[0].at, latest: recent[0], recent,
        } });
    });
    await refreshCreaRecord(holder, room, true);
    corrected = true;
    await refreshCreaRecord(holder, room, true);
    await refreshCreaRecord(holder, room, true);
    assert.deepEqual(posted.map(embed => embed.title), ["Crea finding · Mixed", "Crea finding · Pass"]);
    assert.deepEqual(edited.map(embed => embed.title), ["Crea finding · Mixed · Superseded"]);
    const field = (name: string) => edited[0].fields?.find(item => item.name === name)?.value;
    assert.ok(field("Evidence")?.includes("t=" + mixed.at));
    assert.ok(field("Superseded")?.includes("t=" + pass.at));
});

test("a durable file edit refreshes Crea outside the submission queue without waiting for another test", async t => {
    const { holder } = fixture();
    const { Submission } = await import("../submissions/Submission.js");
    const folder = await fs.mkdtemp(path.join(process.cwd(), ".test-crea-files-"));
    t.after(() => fs.rm(folder, { recursive: true, force: true }));
    const recordId = "A".repeat(22);
    const summary = { people: 1, conversations: 0, lastActivity: 1 };
    const file = { id: "150000000000000004", name: "lamp.litematic", hash: "a".repeat(64) };
    const stored = path.join(folder, "submission.json");
    await fs.writeFile(stored, JSON.stringify({
        [C.CREA_RECORD.id]: { id: recordId, ...summary }, [C.ATTACHMENTS.id]: [file], [C.STATUS.id]: SubmissionStatus.WAITING,
    }));
    const sub = new Submission(holder, room, folder);
    Object.assign(holder, { getSubmissionsManager: () => ({ getSubmission: async () => sub }) });
    Object.assign(sub, { getSubmissionChannel: async () => null });
    const received: string[] = [];
    const seen = Promise.withResolvers<void>();
    t.mock.method(globalThis, "fetch", async () => {
        received.push(JSON.parse(await fs.readFile(stored, "utf8"))[C.ATTACHMENTS.id][0].hash);
        seen.resolve();
        return Response.json({ recordId, summary });
    });
    await sub.load();
    const cfg = sub.getConfigManager();
    cfg.setConfig(C.NAME, "A title edit");
    await sub.save(true);
    await sub.run(async () => {
        cfg.setConfig(C.ATTACHMENTS, [{...file, hash: "b".repeat(64)} as Attachment]);
        await sub.save(true);
    });
    await seen.promise;
    await new Promise(resolve => setImmediate(resolve));
    await sub.save();
    assert.deepEqual(received, ["b".repeat(64)]);
});
test("feedback requires the exact announced failure and a current editor, and duplicate clicks never reopen it", async t => {
    const { FindingFeedbackButton } = await import("./FindingFeedback.js");
    const {recordLink, findingId} = await import("./CreaRecord.js");
    const {holder, submission, cfg} = fixture();
    holder.getConfigManager().setConfig(GuildConfigs.BOT_FEATURES, ["messageMenu"]);
    const bot = "150000000000000088", reviewer = "150000000000000066", message = "150000000000000033";
    const state = {id: "A".repeat(22), people: 1, conversations: 1, lastActivity: 100};
    const file = {id: "input", name: "lever.schem", hash: "1".repeat(64), changed: false};
    const check = {conversation: "conv", tester: "Ava", at: 100, outcome: "fail" as const, tried: "Switch the lever.", observed: "Lamp stayed off.", revision: null, files: [file]};
    const id = findingId(state, check);
    cfg.setConfig(C.CREA_RECORD, state);
    cfg.setConfig(C.CREA_FINDING_NOTICES, {[id]: {stamp: "before", message}});
    let active = true, staff = false, fetches = 0, redraws = 0;
    Object.assign(submission, {save: async () => {}, statusUpdated: async () => {redraws++;}});
    t.mock.method(globalThis, "fetch", async (_url: string, init: RequestInit) => {
        fetches++;
        const data = JSON.parse(Buffer.from(JSON.parse(String(init.body)).message.split(".")[1], "base64url").toString());
        const latest = {...check, at: 200};
        const selected = active ? check : {...check, supersededBy: {conversation: "next", at: 200}};
        // In a busy submission this notice is outside the latest 32.
        const recent = data.kind === "record" && data.finding === id ? [selected] : [latest];
        return Response.json({recordId: state.id, summary: {...state, recent, latest, featured: latest}});
    });
    const answers: string[] = [];
    const press = (mid = message, channel = room) => new FindingFeedbackButton().execute(holder, {
        channelId: room, guildId: holder.getGuildId(), user: {id: reviewer}, client: {user: {id: bot}},
        member: {}, memberPermissions: {has: () => staff}, inGuild: () => true, inCachedGuild: () => false,
        message: {id: mid, channelId: channel, author: {id: bot}, createdTimestamp: 12, embeds: [{url: recordLink(state.id, check)}]},
        deferReply: async () => {}, reply: async (v: {content: string}) => {answers.push(v.content);},
        editReply: async (v: {content: string}) => {answers.push(v.content);},
    } as unknown as ButtonInteraction, id);
    await press();
    assert.equal(fetches, 0);
    staff = true;
    await press("150000000000000090");
    await press(message, "150000000000000091");
    assert.equal(fetches, 0);
    cfg.setConfig(C.ATTACHMENTS, [{...file,hash: "2".repeat(64)} as unknown as Attachment]);
    await press();
    cfg.setConfig(C.ATTACHMENTS, [file as unknown as Attachment]);
    active = false;
    await press();
    assert.deepEqual(cfg.getConfig(C.FEEDBACK), []);
    active = true;
    cfg.setConfig(C.STATUS, SubmissionStatus.ACCEPTED);
    await press();
    await press();
    const feedback = cfg.getConfig(C.FEEDBACK);
    assert.equal(feedback.length, 1);
    assert.equal(feedback[0].messageId, message);
    assert.equal(feedback[0].authorId, reviewer);
    assert.match(feedback[0].text, /Lamp stayed off/);
    cfg.setConfig(C.FEEDBACK, [{...feedback[0], state: "dismissed"}]);
    await press();
    assert.equal(cfg.getConfig(C.FEEDBACK)[0].state, "dismissed");
    assert.equal(redraws, 1);
    assert.match(answers.at(-1)!, /Already/);
});
test("expanding record history does not repost or rewrite legacy evidence cards", async t => {
    const {holder, cfg, submission} = fixture();
    const id = "A".repeat(22), at = Date.now();
    const check = {conversation: "lamp", tried: "Reset", observed: "The lamp lit", outcome: "pass", branch: 0,
        revision: "150000000000000003", tester: "Alex"};
    const key = (time: number) => createHash("sha256").update(id + ":lamp:" + time).digest("hex").slice(0, 24);
    const oldCard = {message: "150000000000000006", stamp: createHash("sha256").update("null").digest("hex").slice(0, 24)};
    cfg.setConfig(C.STATUS_MESSAGE_ID, "150000000000000009");
    cfg.setConfig(C.CREA_RECORD, {id, people: 1, conversations: 1, lastActivity: at});
    cfg.setConfig(C.CREA_FINDINGS_SEEN, [key(at), key(at - 90)]);
    cfg.setConfig(C.CREA_FINDING_NOTICES, {[key(at)]: oldCard});
    const sent: string[] = [], fetched: string[] = [];
    const thread = {archived: false, locked: false, id: room, isSendable: () => true,
        send: async (options: {nonce: string}) => {sent.push(options.nonce); return {id: "150000000000000015"};},
        messages: {fetch: async ({message}: {message: string}) => {fetched.push(message);}}};
    Object.assign(submission, {run: withoutPanelRedraw(), save: async () => {}, getSubmissionChannel: async () => thread});
    const recent = Array.from({length: 20}, (_, i) => ({...check, at: at + 1 - i}));
    t.mock.method(globalThis, "fetch", async (_url: string, init: RequestInit) => {
        const data = JSON.parse(Buffer.from(JSON.parse(String(init.body)).message.split(".")[1], "base64url").toString());
        return Response.json(data.kind === "balance" ? shared : {recordId: id, summary: {people: 1, conversations: 1, lastActivity: at + 1,
            latest: recent[0], recent, counts: {pass: 20, fail: 0, mixed: 0, invalid: 0, superseded: 0, unrated: 0, changed: 0, untested: 0, unknown: 0}}});
    });
    await refreshCreaRecord(holder, room, true);
    await refreshCreaRecord(holder, room, true);
    assert.deepEqual(sent, [key(at + 1)]);
    assert.deepEqual(fetched, []);
    assert.equal(cfg.getConfig(C.CREA_FINDINGS_SEEN)?.length, 21);
    assert.deepEqual(cfg.getConfig(C.CREA_FINDING_NOTICES)[key(at)], oldCard);
});

test("a burst of refreshes during a failed read gets one fresh follow-up request", async t => {
    const { holder, submission, cfg } = fixture();
    Object.assign(submission, { run: withoutPanelRedraw(), save: async () => {} });
    const respond = Promise.withResolvers<Response>();
    let reads = 0;
    t.mock.method(globalThis, "fetch", async (_url: string, init: RequestInit) => {
        const data = JSON.parse(Buffer.from(JSON.parse(String(init.body)).message.split(".")[1], "base64url").toString());
        if (data.kind === "balance") return Response.json(shared);
        if (++reads === 1) return respond.promise;
        return Response.json({ recordId: "A".repeat(22), summary: { people: 1, conversations: 1, lastActivity: 100 } });
    });
    const first = refreshCreaRecord(holder, room, true);
    const queued = Promise.allSettled(Array.from({ length: 8 }, () => refreshCreaRecord(holder, room, true)));
    respond.resolve(Response.json({ error: "unavailable" }, { status: 503 }));
    await assert.rejects(first, /temporarily unavailable/);
    assert.ok((await queued).every(result => result.status === "fulfilled"));
    assert.equal(reads, 2);
    assert.equal(cfg.getConfig(C.CREA_RECORD)?.lastActivity, 100);
});

test("a burst of forced reads shares the snapshot requested after the active lookup", async t => {
    const { readCreaRecord } = await import("./CreaRecord.js");
    const { holder } = fixture();
    let reads = 0;
    t.mock.method(globalThis, "fetch", async () => Response.json({
        recordId: "A".repeat(22), summary: { people: 1, conversations: 1, lastActivity: ++reads },
    }));
    const current = readCreaRecord(holder, room);
    const follow = Promise.all(Array.from({ length: 5 }, () => readCreaRecord(holder, room, true)));
    assert.equal((await current)?.lastActivity, 1);
    assert.deepEqual((await follow).map(result => result?.lastActivity), [2, 2, 2, 2, 2]);
    assert.equal(reads, 2);
});

test("a published checklist resumes at the saved mixed and passing results and announces each new result once", async t => {
    const { watchCreaRecordsIfDue } = await import("./CreaRecord.js");
    await import("../review/OpenSubmissions.js");
    await import("../review/BoardMessage.js");
    await import("../submissions/sections/LastLooked.js");
    const { holder, submission, cfg } = fixture();
    const recordId = "A".repeat(22), cursor = "A".repeat(16);
    const initial = { people: 1, conversations: 1, lastActivity: 300 };
    cfg.setConfig(C.STATUS, SubmissionStatus.ACCEPTED);
    cfg.setConfig(C.STATUS_MESSAGE_ID, "150000000000000009");
    cfg.setConfig(C.CREA_RECORD, {id: recordId, ...initial});
    const check = {conversation: "test", tester: "Alex", revision: null, tried: "Deposit items", observed: "Counted output"};
    const mixed = (at: number) => ({...check, at, outcome: "mixed", supersededBy: {conversation: "test", at: at + 100}});
    const recent = [{...check, at: 300, outcome: "pass"}, mixed(200), mixed(100)];
    const sent: string[] = [];
    const thread = {id: room, archived: false, locked: false, isSendable: () => true,
        send: async (options: {embeds: APIEmbed[]}) => {
            sent.push(options.embeds[0].title!);
            return {id: "15000000000000001" + sent.length};
        }};
    Object.assign(submission, {run: withoutPanelRedraw(), save: async () => {}, getSubmissionChannel: async () => thread});
    Object.assign(holder, {getGuildFolder: () => ".", getSubmissionsManager: () => ({
        getSubmission: async () => submission, cachedSubmission: () => submission, getSubmissionsList: async () => [room],
    })});
    let polls = 0, reads = 0;
    t.mock.method(globalThis, "fetch", async (_url: string, init: RequestInit) => {
        const data = JSON.parse(Buffer.from(JSON.parse(String(init.body)).message.split(".")[1], "base64url").toString());
        if (data.kind === "recordChanges") return Response.json({cursor: cursor + ":" + ++polls, reset: polls === 1, submissions: [room]});
        if (data.kind === "balance") return Response.json(shared);
        reads++;
        return Response.json({recordId, summary: {...initial, lastActivity: recent[0].at, latest: recent[0], recent}});
    });
    const tick = async () => {
        watchCreaRecordsIfDue(holder);
        await new Promise(resolve => setImmediate(resolve));
    };
    await tick();
    assert.equal(cfg.getConfig(C.CREA_FINDINGS_SEEN)?.length, 3);
    assert.deepEqual(sent, []);
    for (const outcome of ["fail", "pass"]) {
        recent.unshift({...check, at: recent[0].at + 100, outcome});
        await tick();
        await tick();
    }
    assert.equal(reads, 5, "events bypass the 15s read cache and resume polling on the next tick");
    assert.deepEqual(sent, ["Crea finding · Fail", "Crea finding · Pass"]);
    assert.equal(cfg.getConfig(C.CREA_FINDINGS_SEEN)?.length, 5);
    assert.equal(cfg.getConfig(C.STATUS), SubmissionStatus.ACCEPTED);
    cfg.setConfig(C.STATUS, SubmissionStatus.RETRACTED);
    recent.unshift({...check, at: 600, outcome: "pass"});
    await tick();
    assert.equal(cfg.getConfig(C.CREA_RECORD)?.lastActivity, 600);
    assert.equal(sent.length, 3, "authors can still fix and retest a retracted post");
    cfg.setConfig(C.STATUS, SubmissionStatus.REJECTED);
    recent.unshift({...check, at: 700, outcome: "fail"});
    await refreshCreaRecord(holder, room, true);
    assert.equal(cfg.getConfig(C.CREA_RECORD)?.lastActivity, 600);
    assert.equal(sent.length, 3);
});

test("an unavailable record cannot stall a change batch, and retries skip closed submissions", async t => {
    const { watchCreaRecordsIfDue } = await import("./CreaRecord.js");
    await import("../review/OpenSubmissions.js");
    const { holder, submission, cfg } = fixture();
    const other = "150000000000000003", cursor = "A".repeat(16) + ":3";
    let now = Date.now(), recovered = false;
    t.mock.method(Date, "now", () => now);
    const reads: string[] = [], polls: string[] = [];
    const closed = new ConfigManager("closed-never-written.json");
    closed.setConfig(C.STATUS, SubmissionStatus.REJECTED);
    Object.assign(submission, { run: withoutPanelRedraw(), save: async () => {} });
    Object.assign(holder, { getSubmissionsManager: () => ({ getSubmission: async (id: string) => {
        if (id === other && recovered) return { getConfigManager: () => closed };
        return submission;
    } }) });
    t.mock.method(globalThis, "fetch", async (_url: string, init: RequestInit) => {
        const data = JSON.parse(Buffer.from(JSON.parse(String(init.body)).message.split(".")[1], "base64url").toString());
        if (data.kind === "recordChanges") {
            polls.push(data.cursor);
            return Response.json({ cursor, reset: false, submissions: data.cursor ? [] : [room, author, other] });
        }
        if (data.kind === "balance") return Response.json(shared);
        reads.push(data.submission);
        if (data.submission === room && !recovered) return Response.json({}, {status: 503});
        return Response.json({ recordId: "A".repeat(22), summary: { people: 1, conversations: 1, lastActivity: reads.length } });
    });
    const tick = async () => {
        now += 31_000;
        watchCreaRecordsIfDue(holder);
        await new Promise(resolve => setImmediate(resolve));
    };
    await tick();
    await tick();
    assert.deepEqual(reads, [room, author]);
    recovered = true;
    await tick();
    await tick();
    assert.deepEqual(reads, [room, author, room]);
    assert.equal(polls[0], "");
    assert.equal(polls[1], cursor);
    assert.equal(cfg.getConfig(C.CREA_RECORD)?.lastActivity, 3);
});


test("published evidence follows a corrected observation at unchanged counts and clears hidden results without new posts", async t => {
    const {holder,submission,cfg}=fixture();
    const folder=await fs.mkdtemp(path.join(process.cwd(),".test-watch-post-"));
    t.after(()=>fs.rm(folder,{recursive:true,force:true}));
    const post={forumId:"archive", threadId:"test-post", threadURL:"https://example.org/post",
        continuingMessageIds:["files"],uploadMessageId:"uploads"};
    cfg.setConfig(C.STATUS, SubmissionStatus.ACCEPTED);
    cfg.setConfig(C.POST,post);
    holder.getConfigManager().setConfig(GuildConfigs.GITHUB_REPO_URL,"https://github.com/Example/Archive");
    const changes:string[]=[];
    const message={id:"files",channelId:post.threadId,author:{id:"bot"},content:"## Files\nSchematic",
        edit:async (options:{content:string})=>{changes.push(options.content);message.content=options.content;}};
    const thread={id:post.threadId,client:{user:message.author},ownerId:"bot",parentId:post.forumId,guildId:holder.getGuildId(),
        isThread:()=>true,archived:false,messages:{fetch:async()=>message}};
    const writes:Promise<unknown>[]=[];
    const repository={
        getLastPushError:()=>null,getBranchName:()=>"main",getConfigManager:()=>holder.getConfigManager(),
        withRepoLock:(work:()=>Promise<unknown>)=>{const pending=work();writes.push(pending);return pending;},
        findEntryBySubmissionId:async()=>({entry:{getData:()=>({id:room,post,attachments:[]}),getFolderPath:()=>folder},
            entryRef:{path:"D001_Sorter"},channelRef:{path:"devices"}}),
    };
    Object.assign(holder,{getRepositoryManager:()=>repository,
        getGuild:()=>({id:holder.getGuildId(),channels:{fetch:async()=>thread}})});
    Object.assign(submission,{save:async()=>{},run:withoutPanelRedraw()});
    const counts={pass:1,fail:0,mixed:0,invalid:0,changed:0,superseded:0,unrated:0,untested:0,unknown:0};
    const finding={at:100,conversation:"trial",revision:null,tester:"Tester",outcome:"pass",
        tried:"Sent a full stack.",observed:"First observation."};
    let lastActivity=123,hidden=false,reads=0;
    t.mock.method(globalThis,"fetch",async (_url:string,init:RequestInit)=>{
        const data=JSON.parse(Buffer.from(JSON.parse(String(init.body)).message.split(".")[1],"base64url").toString());
        if (data.kind==="balance") return Response.json(shared);
        reads++;
        return Response.json({recordId:"B".repeat(22),summary:{people:1,conversations:hidden?0:1,lastActivity,
            ...(!hidden&&{counts,featured:finding,recent:[finding]})}});
    });
    const refresh=async()=>{
        await refreshCreaRecord(holder,room,true);
        await Promise.all(writes);
    };
    await refresh();
    assert.match(message.content,/First observation/);
    assert.doesNotMatch(JSON.stringify(cfg.getConfig(C.CREA_RECORD)),/observation|trial|Sent a full stack/);
    lastActivity++;
    await refresh();
    assert.equal(writes.length,1,"ordinary conversation activity never enters the archive lock");
    finding.observed="All 64 items arrived.";
    await refresh();
    assert.match(message.content,/All 64 items arrived/);
    assert.doesNotMatch(message.content,/First observation/);
    assert.equal(changes.length,2);
    hidden=true;
    await refresh();
    assert.equal(message.content,"## Files\nSchematic");
    assert.equal(changes.length,3);
    assert.equal(reads,4,"the watcher reuses its signed snapshot on each edit");
    assert.equal(cfg.getConfig(C.STATUS),SubmissionStatus.ACCEPTED);
});
