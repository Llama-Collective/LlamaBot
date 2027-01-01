import "../testing/nativeStubs.js";
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { MessageFlags, MessageFlagsBitField, type ChatInputCommandInteraction, type ForumThreadChannel, type Message, type MessageEditOptions } from "discord.js";
import { fakeGuild } from "../testing/FakeGuild.js";
import { guardedRetraction, removeMessages, RemovalDenied, MESSAGE_WINDOW, MESSAGE_LIMIT, RETRACTION_LIMIT, RETRACTION_WINDOW, retireOutput } from "./RemovalLimits.js";

const { BulkDeleteCommand } = await import("../commands/BulkDeleteCommand.js");
const { AntiSpamSystem } = await import("./AntiSpamSystem.js");
const { retirePost, writeThreadMessages } = await import("../archive/ArchivePost.js");
const { EntryRemoval } = await import("../archive/EntryRemoval.js");

async function fixture(t: TestContext) {
    const dir = await fs.mkdtemp(path.join(process.cwd(), ".llama-limit-"));
    t.after(() => fs.rm(dir, { recursive: true, force: true }));
    const fresh = () => Object.assign(fakeGuild(), { getGuildFolder: () => dir, getBot: () => ({ client: { user: { id: "llama" } } }) });
    const holder = fresh();
    const deleted: string[] = [];
    const message = (id: string, channel = "origin") => ({
        id, guildId: holder.getGuildId(), channelId: channel, delete: async () => deleted.push(id),
    }) as unknown as Message;
    return { holder, fresh, dir, message, deleted };
}

test("the deletion limit is shared across channels and holders, cannot truncate a large batch and survives a restart", async t => {
    const f = await fixture(t);
    const many = Array.from({ length: MESSAGE_LIMIT + 1 }, (_, i) => f.message(String(i)));
    await assert.rejects(removeMessages(f.holder, many), RemovalDenied);
    assert.deepEqual(f.deleted, []);
    assert.equal(MESSAGE_LIMIT, 30);
    assert.equal(await removeMessages(f.holder, many.slice(0, 29)), 29);
    await assert.rejects(removeMessages(f.fresh(), [f.message("5", "other"), f.message("6", "other")]), /10 minutes/);
    assert.equal(await removeMessages(f.fresh(), [f.message("7", "other")]), 1);
    await assert.rejects(removeMessages(f.holder, [f.message("8")]), RemovalDenied);
    assert.equal(f.deleted.length, MESSAGE_LIMIT);
    t.mock.timers.enable({ apis: ["Date"], now: Date.now() + MESSAGE_WINDOW + 1000 });
    assert.equal(await removeMessages(f.fresh(), [f.message("9")]), 1);
});

test("bad state, foreign channels, thread starters, API errors and concurrent requests fail closed", async t => {
    const f = await fixture(t);
    const file = path.join(f.dir, "removal-messages.json");
    await fs.writeFile(file, "{oops");
    t.mock.method(console, "error", () => {});
    await assert.rejects(removeMessages(f.holder, [f.message("1")]), /Nothing was removed/);
    assert.deepEqual(f.deleted, []);
    await fs.unlink(file);
    for (const message of [f.message("2", "2"), Object.assign(f.message("3"), { hasThread: true }), Object.assign(f.message("4"), { guildId: "other" })]) {
        await assert.rejects(removeMessages(f.holder, [message]), RemovalDenied);
    }
    const results = await Promise.allSettled(Array.from({ length: 12 }, (_, i) =>
        removeMessages(f.fresh(), Array.from({ length: MESSAGE_LIMIT }, (_, j) => f.message(`${i}-${j}`)))));
    assert.equal(results.filter(r => r.status === "fulfilled").length, 1);
    assert.equal(f.deleted.length, MESSAGE_LIMIT);
    await fs.unlink(file);
    const failing = Object.assign(f.message("fail"), { delete: async () => { throw new Error("Ambiguous"); } });
    assert.equal(await removeMessages(f.holder, [failing, f.message("also")]), 0);
    await assert.rejects(removeMessages(f.holder, Array.from({ length: MESSAGE_LIMIT - 1 }, (_, i) => f.message(String(i)))), RemovalDenied);
});

test("cleaning up tracked bot output preserves a full or unused staff allowance", async t => {
    const f = await fixture(t);
    const bot = (id: string) => Object.assign(f.message(id), { author: { id: "llama" } });
    for (let i = 0; i < 35; i++) await retireOutput(f.holder, bot(`old-${i}`), "Done");
    assert.equal(f.deleted.length, 35);
    assert.deepEqual(await fs.readdir(f.dir), []);
    await removeMessages(f.holder, Array.from({ length: 30 }, (_, i) => bot(`staff-${i}`)));
    const file = path.join(f.dir, "removal-messages.json");
    const full = await fs.readFile(file, "utf8");
    await assert.rejects(removeMessages(f.holder, [bot("staff-again")]), RemovalDenied);
    await retireOutput(f.holder, bot("last"), "Done");
    assert.equal(f.deleted.at(-1), "last");
    for (const props of [{ author: { id: "member" } }, { guildId: "foreign" }, { hasThread: true },
        { pinned: true }, { webhookId: "relay" }, { channelId: "protected" }]) {
        await retireOutput(f.holder, Object.assign(bot("protected"), props), "Done");
    }
    assert.equal(f.deleted.length, 66);
    assert.equal(await fs.readFile(file, "utf8"), full);
});

test("automatic spam cleanup affects only this server's recent messages by the detected account", async t => {
    const f = await fixture(t);
    const msg = (id: string, props = {}) => Object.assign(f.message(id), {
        author: { id: "offender" }, createdTimestamp: Date.now(), channel: { id: "trap", isSendable: () => false },
    }, props);
    const spam = Array.from({ length: 33 }, (_, i) => msg(`spam-${i}`));
    const history = [...spam, msg("old", { createdTimestamp: 1 }), msg("pinned", { pinned: true }),
        msg("elsewhere", { guildId: "other" }), msg("discussion", { hasThread: true }), msg("origin"),
        msg("webhook", { webhookId: "bridge" }), msg("unrelated", { author: { id: "member" } })];
    const channel = { isTextBased: () => true, isThread: () => false, messages: { fetch: async () => history } };
    Object.assign(f.holder, {
        getGuild: () => ({ channels: { cache: [channel] }, members: { fetch: async () => ({ manageable: true, timeout: async () => {} }) } }),
        getConfigManager: () => ({ getConfig: () => "trap" }),
    });
    assert.ok(await new AntiSpamSystem(f.holder).handleHoneypotMessage(msg("trigger")));
    assert.deepEqual(f.deleted, ["trigger", ...spam.map(m => m.id)]);
    assert.deepEqual(await fs.readdir(f.dir), []);
});

test("three retractions per server roll off individually after five minutes, independently of message deletions", async t => {
    const f = await fixture(t);
    const other = await fixture(t);
    const now = Date.now();
    t.mock.timers.enable({ apis: ["Date"], now });
    assert.equal(RETRACTION_LIMIT, 3);
    assert.equal(RETRACTION_WINDOW, 300_000);
    assert.equal(MESSAGE_WINDOW, 600_000);
    await removeMessages(f.holder, Array.from({ length: MESSAGE_LIMIT }, (_, i) => f.message(String(i))));
    let changes = 0;
    const retract = () => guardedRetraction(f.fresh(), async () => ++changes);
    assert.equal(await retract(), 1);
    t.mock.timers.tick(60_000);
    assert.equal(await retract(), 2);
    t.mock.timers.tick(60_000);
    assert.equal(await retract(), 3);
    await assert.rejects(retract(), /3 archive retractions every 5 minutes/);
    assert.equal(await guardedRetraction(other.holder, async () => "other server"), "other server");
    t.mock.timers.tick(179_999);
    await assert.rejects(retract(), RemovalDenied);
    t.mock.timers.tick(1);
    assert.equal(await retract(), 4);
    await assert.rejects(retract(), RemovalDenied);
    await assert.rejects(removeMessages(f.fresh(), [f.message("more")]), /10 minutes/);
    t.mock.timers.tick(60_000);
    assert.equal(await retract(), 5);
    t.mock.timers.tick(240_000);
    assert.equal(await removeMessages(f.fresh(), [f.message("more")]), 1);
});

test("retractions keep a prior reservation across restarts, block overlapping work and count failed attempts", async t => {
    const f = await fixture(t);
    const now = Date.now();
    t.mock.timers.enable({ apis: ["Date"], now });
    const file = path.join(f.dir, "removal-retraction.json");
    await fs.writeFile(file, JSON.stringify([now - 1000]));
    let changes = 0;
    await guardedRetraction(f.holder, async () => {
        changes++;
        await assert.rejects(guardedRetraction(f.fresh(), async () => changes++), /active/);
        assert.equal(await removeMessages(f.holder, [f.message("x")]), 1);
        t.mock.timers.tick(500);
    });
    await assert.rejects(guardedRetraction(f.fresh(), async () => { throw new Error("Git error"); }), /Git error/);
    await assert.rejects(guardedRetraction(f.fresh(), async () => changes++), /5 minutes/);
    assert.deepEqual(JSON.parse(await fs.readFile(file, "utf8")), [now - 1000, now + 500, now + 500]);
    assert.equal(changes, 1);
    t.mock.timers.tick(RETRACTION_WINDOW - 500);
    await guardedRetraction(f.fresh(), async () => changes++);
    await assert.rejects(guardedRetraction(f.fresh(), async () => changes++), RemovalDenied);
    t.mock.timers.tick(500);
    await guardedRetraction(f.fresh(), async () => changes++);
    assert.equal(changes, 3);
});

test("a slow change that loses its completion record stays locked even after the original reservation expires", async t => {
    const f = await fixture(t);
    const ledger = path.join(f.dir, "removal-retraction.json");
    const log = t.mock.method(console, "error", () => {});
    t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
    const result = await guardedRetraction(f.holder, async () => {
        t.mock.timers.tick(RETRACTION_WINDOW + 1);
        // Simulate a write failure after Git has already committed the change.
        await fs.rename(ledger, ledger + ".before");
        await fs.mkdir(ledger);
        return "committed";
    });
    assert.equal(result, "committed");
    assert.equal(log.mock.callCount(), 1);
    await fs.rmdir(ledger);
    await fs.rename(ledger + ".before", ledger);
    await assert.rejects(guardedRetraction(f.fresh(), async () => assert.fail("Second retraction")), /interrupted/);
    assert.equal(await removeMessages(f.holder, [f.message("1")]), 1);
});

test("a Discord deletion never removes an archive entry. Repository retraction reserves before it can queue", async t => {
    const f = await fixture(t);
    t.mock.method(console, "warn", () => {});
    let writes = 0;
    const repo = { requireGit: () => ({}), withRepoLock: async () => { writes++; throw new Error("Simulated stop"); } };
    const removal = new EntryRemoval(f.holder, repo as never, {} as never, {} as never,
        { getSubmissionIDByPostID: async () => "id" } as never, { has: () => false } as never);
    for (let i = 0; i < 20; i++) await removal.handlePostThreadDelete({ id: String(i) } as ForumThreadChannel);
    assert.equal(writes, 0);
    for (let i = 0; i < RETRACTION_LIMIT; i++) {
        await assert.rejects(removal.retractSubmission({} as never, "test"), /Simulated stop/);
    }
    await assert.rejects(removal.retractSubmission({} as never, "test"), RemovalDenied);
    assert.equal(writes, RETRACTION_LIMIT);
});

test("deleteconvo rejects the entire selection above the cap and reads only the marked range", async t => {
    const f = await fixture(t);
    const replies: string[] = [];
    const interaction = {
        user: { id: "staff" }, memberPermissions: { has: () => true }, inGuild: () => true, channelId: "origin",
        deferReply: async () => {}, editReply: async (text: string) => replies.push(text),
    } as unknown as ChatInputCommandInteraction;
    const marks = { startMessageId: "10", endMessageId: "40" };
    const channel = {
        guildId: f.holder.getGuildId(), isTextBased: () => true, isVoiceBased: () => false,
        permissionsFor: () => ({ has: () => true }),
        messages: { fetch: async ({ limit, before }: {limit: number; before: string}) => {
            assert.equal(limit, MESSAGE_LIMIT + 1);
            assert.equal(before, "41");
            return Array.from({ length: limit }, (_, i) => f.message(String(40 - i)));
        } },
    };
    Object.assign(f.holder, {
        getGuild: () => ({ id: channel.guildId, channels: { fetch: async () => channel }, members: { fetch: async () => ({}), me: {} } }),
        getBot: () => ({ getTempDataStore: () => ({ getEntry: () => ({ data: marks, expiresAt: Date.now() + 1e5 }), removeEntry: () => {} }) }),
    });
    const command = new BulkDeleteCommand();
    await command.execute(f.holder, interaction);
    assert.deepEqual(f.deleted, []);
    assert.match(replies.at(-1)!, /at most 30/);
    marks.startMessageId = "11";
    await command.execute(f.holder, interaction);
    assert.deepEqual(f.deleted, Array.from({ length: 30 }, (_, i) => String(40 - i)));
});

test("retracting a starter clears embed suppression and uses text if Discord drops the notice", async () => {
    for (const outcome of ["visible", "empty", "suppressed", "failed"]) {
        const edits: MessageEditOptions[] = [];
        const starter = {
            id: "post", author: { id: "bot" },
            async edit(options: MessageEditOptions) {
                edits.push(options);
                if (outcome === "failed" && edits.length === 1) throw new Error("Upload failed");
                const flags = new MessageFlagsBitField(outcome === "suppressed" || !options.flags ? MessageFlags.SuppressEmbeds : 0);
                return { flags, embeds: outcome === "empty" ? [] : [{ title: "Post retracted" }] };
            },
        };
        const thread = {
            id: "post", parentId: "forum", ownerId: "bot", name: "Example", client: { user: starter.author },
            permissionsFor: () => ({ has: () => true }), fetchStarterMessage: async () => starter,
            edit: async () => {}, setArchived: async () => {},
        } as unknown as ForumThreadChannel;
        await retirePost(thread, { forumId: "forum", threadId: "post", continuingMessageIds: [] } as never, "Entry retracted.");
        assert.deepEqual(edits[0].flags, []);
        assert.equal(edits[0].embeds?.length, 1);
        assert.equal(edits.length, outcome === "visible" ? 1 : 2);
        if (outcome !== "visible") assert.equal(edits[1].content, "Entry retracted.");
    }
});

test("expanding, shrinking and retiring posts leaves member replies and the thread intact", async t => {
    const f = await fixture(t);
    const edits = new Map<string, string>();
    const botMessage = (id: string, author = "llama") => ({
        ...f.message(id), author: { id: author }, edit: async ({ content }: { content: string }) => { edits.set(id, content); return { id }; },
    });
    const messages = new Map([["human", botMessage("human", "member")], ["part", botMessage("part")]]);
    let archived = false;
    const thread = {
        id: "post", parentId: "forum", client: f.holder.getBot().client, ownerId: "llama", name: "Post",
        edit: async () => {}, setArchived: async () => { archived = true; },
        fetchStarterMessage: async () => botMessage("post"),
        messages: { fetch: async (id: string) => {
            assert.equal(typeof id, "string", "must never fetch the discussion for deletion");
            return messages.get(id)!;
        } },
        send: async () => { messages.set("added", botMessage("added")); return messages.get("added"); },
    } as unknown as ForumThreadChannel;
    const chunks = ["title", "body", "added"].map(content => ({ content, embeds: [], showEmbed: false }));
    const ids = await writeThreadMessages(f.holder, thread, chunks, ["part", "human"], async () => {});
    assert.deepEqual(ids, ["part", "added"]);
    assert.deepEqual(f.deleted, []);
    await writeThreadMessages(f.holder, thread, chunks.slice(0, 2), ids, async () => {});
    assert.deepEqual(f.deleted, ["added"]);
    await retirePost(thread, { forumId: "forum", threadId: "post", continuingMessageIds: ["human", "part"] } as never, "Entry retracted.");
    assert.equal(edits.get("post"), "Entry retracted.");
    assert.ok(archived);
    assert.equal(edits.has("human"), false);
    assert.deepEqual(f.deleted, ["added"]);
});
