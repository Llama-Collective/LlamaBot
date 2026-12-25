import "../testing/nativeStubs.js";
import { test } from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { ChannelType, type Message } from "discord.js";
import { fakeGuild } from "../testing/FakeGuild.js";
import { GuildConfigs } from "../config/GuildConfigs.js";
import { BotStateConfigs, utcMonth } from "../features/BotState.js";
import type { SysAdminCommandContext } from "./SysAdminCommandContext.js";
import { prepareTestingFolder } from "../crea/TestingFolder.js";

const { SysAdminCommandHandler } = await import("./SysAdminCommandHandler.js");
const { archiveSize } = await import("./commands/MonitorSysAdminCommand.js");
const { SubmissionsManager } = await import("../submissions/SubmissionsManager.js");
const guild = "150000000000000011", other = "150000000000000012";
const { privateKey } = generateKeyPairSync("ed25519");

test("a draft owns one testing leaf, skipped by media storage totals and retained after thread deletion", async t => {
    const root = await fs.mkdtemp(path.resolve(".test-storage-"));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    const folder = path.join(root, guild);
    const manager = new SubmissionsManager(fakeGuild(), root);
    await assert.rejects(prepareTestingFolder(folder, ""));
    await fs.mkdir(folder);
    await fs.writeFile(path.join(folder, "submission.json"), "{}");
    const dest = await prepareTestingFolder(folder, "");
    assert.equal(dest, path.join(folder, "crea-testing"));
    assert.equal(await prepareTestingFolder(folder, ""), dest);
    await fs.writeFile(path.join(dest, "session"), "saved");
    assert.deepEqual(await manager.getSubmissionsList(), [guild]);
    assert.deepEqual(await archiveSize(root, Date.now() + 5000), { size: 2, files: 1, partial: false });
    const submission = await manager.getSubmission(guild);
    assert.ok(submission);
    const busy = t.mock.method(submission, "canDiscard", () => false);
    await manager.threadDeleted(guild);
    assert.deepEqual(await manager.getSubmissionsList(), []);
    await fs.access(path.join(folder, "submission.json"));
    busy.mock.restore();
    await manager.purgeOldSubmissions();
    assert.deepEqual(await manager.getSubmissionsList(), []);
    assert.equal(await manager.getSubmission(guild), null);
    assert.equal(await fs.readFile(path.join(dest, "session"), "utf8"), "saved");
    await fs.mkdir(path.join(root, other));
    await fs.writeFile(path.join(root, other, "submission.json"), "{}");
    await fs.symlink(dest, path.join(root, other, "crea-testing"));
    await assert.rejects(prepareTestingFolder(path.join(root, other), ""), /Unsafe/);
});

test("only a direct sysadmin DM can inspect totals and only a connected archive ID can narrow them", async t => {
    const folder = await fs.mkdtemp(path.resolve(".test-monitor-"));
    t.after(() => fs.rm(folder, { recursive: true, force: true }));
    t.mock.method(console, "log", () => {});
    const requests: string[] = [];
    let failure = false;
    t.mock.method(globalThis, "fetch", async (_url: string, init: RequestInit) => {
        const payload = JSON.parse(Buffer.from(JSON.parse(String(init.body)).message.split(".")[1], "base64url").toString());
        assert.equal(payload.kind, "monitor");
        assert.deepEqual(Object.keys(payload).sort(), ["archive", "iat", "jti", "kind"]);
        requests.push(payload.archive);
        if (failure) throw new Error("provider-private-message");
        return Response.json({ storage: { sessions: 1, bytes: 2048, high: 0, largest: 2048, limit: 536870912 },
            tabs: 2, credits: { spent: 7.5, available: 92.5, allowance: 100 }, unexpected: "not-public" });
    });
    const guilds = new Map([guild, other].map((id, i) => {
        const holder = fakeGuild([], id);
        holder.getConfigManager().setConfig(GuildConfigs.CREA_FEATURES, ["testWithCrea"]);
        holder.getConfigManager().setConfig(GuildConfigs.AGENT_MONTHLY_TOKENS, 100_000);
        holder.getBotState().setConfig(BotStateConfigs.AI_SPEND, {
            current: { month: utcMonth(Date.now()), tokens: (i + 1) * 1000, by: { "private-job": 123 } }, previous: null,
        });
        Object.assign(holder, { getBot: () => ({getCreaGrantKey: () => privateKey}), getGuild: () => ({name: "Archive " + i}),
            getGuildFolder: () => folder,
            getRepositoryManager: () => ({isReady: () => true, getLastPushError: () => i ? { at: 1, message: "hidden-error" } : null}) });
        return [id, holder] as const;
    }));
    const admin = new SysAdminCommandHandler("owner", { guilds, client: {ws: { ping: 15 }} } as unknown as SysAdminCommandContext);
    const replies: string[] = [];
    const invoke = (content: string, id = "owner", type = ChannelType.DM) => admin.handleMessage({
        content, author: {id}, inGuild: () => type === ChannelType.GuildText,
        channel: { type }, reply: async (payload: {embeds?: unknown[]; content?: string}) => {
            replies.push(JSON.stringify(payload.embeds ?? payload.content ?? payload));
        },
    } as unknown as Message);
    await invoke("/monitor", "other");
    await invoke("/monitor", "owner", ChannelType.GuildText);
    await invoke("/monitor", "owner", ChannelType.GroupDM);
    assert.equal(replies.length, 0);
    await invoke("/monitor invalid");
    assert.match(replies.pop()!, /server ID/);
    assert.equal(requests.length, 0);
    await invoke("/monitor " + guild);
    const single = replies.pop()!;
    assert.deepEqual(requests, [guild]);
    for (const label of ["Storage", "Memory", "CPU load", "2 live tabs", "7.5", "1,000 / 100,000", "512 MiB", "15 ms"]) assert.ok(single.includes(label), label);
    assert.doesNotMatch(single, /private-job|provider-private-message|not-public|hidden-error|Archive 1/);
    await invoke("/monitor");
    const all = replies.pop()!;
    assert.match(all, /3,000 \/ 200,000/);
    assert.match(all, /Archive push failed/);
    assert.match(all, /2 sessions/);
    assert.doesNotMatch(all, /hidden-error|private-job|not-public/);
    failure = true;
    await invoke("/monitor " + other);
    const partial = replies.pop()!;
    assert.match(partial, /Crea unavailable/);
    assert.match(partial, /Memory/);
    assert.doesNotMatch(partial, /provider-private-message/);
});
