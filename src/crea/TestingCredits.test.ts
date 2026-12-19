import "../testing/nativeStubs.js";
import assert from "node:assert/strict";
import { generateKeyPairSync, verify } from "node:crypto";
import { test } from "node:test";
import type { ButtonInteraction } from "discord.js";
import { ConfigManager } from "../config/ConfigManager.js";
import { GuildConfigs } from "../config/GuildConfigs.js";
import type { Submission } from "../submissions/Submission.js";
import { SubmissionConfigs as C } from "../submissions/SubmissionConfigs.js";
import { SubmissionStatus } from "../submissions/SubmissionStatus.js";
import { fakeGuild } from "../testing/FakeGuild.js";
import { screenText } from "../testing/ScreenText.js";

const { cachedTestingCredits, creditLine, creditsOf, refreshTestingCredits } = await import("./TestingCredits.js");
const { TestWithCreaButton } = await import("../components/buttons/TestWithCreaButton.js");
const { refreshCreaRecord, cachedFinding } = await import("./CreaRecord.js");
const { privateKey, publicKey } = generateKeyPairSync("ed25519");
const room = "150000000000000001", author = "150000000000000002";
const shared = { state: "open", submission: 31.75 } as const;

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

test("credit labels distinguish an empty pool, a freeze and an unavailable balance", () => {
    assert.equal(creditLine(shared, "private"), "31.75 AI credits left for this submission");
    assert.equal(creditLine(shared, "public"), "Crea testing · 31.75 AI credits left for this submission");
    assert.match(creditLine({ ...shared, submission: 0 }, "public"), /0 AI credits left/);
    assert.match(creditLine({ ...shared, submission: 1 }, "private"), /^1 AI credit left/);
    assert.match(creditLine({ state: "frozen" }, "private"), /paused/);
    assert.match(creditLine({ state: "disabled" }, "public"), /No AI budget/);
    assert.match(creditLine(null, "private"), /unavailable/);
    assert.equal(creditLine(undefined, "public"), "");
    for (const value of [null, {}, { ...shared, submission: Infinity },
        { ...shared, submission: -1 }, { ...shared, submission: NaN }, { ...shared, submission: "10" }]) {
        assert.equal(creditsOf(value), null);
    }
    assert.deepEqual(creditsOf({ ...shared, personal: 100, archive: 12345.67 }), shared);
    assert.deepEqual(creditsOf({ ...shared, state: "closed" }), { state: "closed" });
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
        t.mock.method(globalThis, "fetch", () => slow.promise);
        const sent: unknown[] = [];
        const user = { id: author, username: "Tester", displayName: "Tester" };
        const interaction = {
            channelId: room, user, member: { user, roles: { cache: new Map() } },
            inCachedGuild: () => true, inGuild: () => true, memberPermissions: { has: () => staff },
            channel: { ownerId: author, isThread: () => true },
            reply: async (message: unknown) => sent.push(message),
            editReply: async (message: unknown) => sent.push(message),
        } as unknown as ButtonInteraction;
        await new TestWithCreaButton().execute(holder, interaction);
        assert.equal(sent.length, 1);
        assert.match(screenText(sent[0]), /Personal link/);
        slow.resolve(Response.json({ ...shared, archive: 12345.67 }));
        await refreshTestingCredits(submission);
        await new Promise((resolve) => setImmediate(resolve));
        assert.equal(sent.length, 2);
        const link = (message: unknown) => JSON.stringify(message).match(/#grant=[\w.-]+/)?.[0];
        assert.ok(link(sent[0]) && link(sent[0]) === link(sent[1]));
        const text = screenText(sent[1]);
        assert.match(text, /-# 31\.75 AI credits left for this submission/);
        assert.doesNotMatch(text, /12,345|12345|in this archive/);
    });
}
