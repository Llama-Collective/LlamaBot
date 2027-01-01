import "../testing/nativeStubs.js";
import { test } from "node:test";
import assert from "node:assert/strict";
import { ChannelType, Collection, MessageFlags, MessageType, type ButtonInteraction, type WebhookMessageCreateOptions } from "discord.js";
import { fakeGuild } from "../testing/FakeGuild.js";
import { Job } from "../staff/Jobs.js";
import { saveMoveConvoData, getOrMakeMoveConvoData } from "./MoveConvoTool.js";

const { copyMove, finishMove } = await import("./VerifiedMove.js");

function setup(count = 8, failsAt = -1) {
    const holder = fakeGuild();
    const staff = { id: "operator", user: { bot: false } };
    const bot = { id: "bot" };
    const guildId = holder.getGuildId();
    const flags = { access: true, sent: 0, webhookRemoved: false };
    const replies: string[] = [], removed: string[] = [];
    function message(id: string, channelId: string, content: string, file: boolean) {
        const attachments = new Collection<string, { id: string; name: string; url: string; size: number; spoiler: boolean; description: string | null }>();
        if (file) attachments.set(id, { id, name: "world.zip", url: "https://cdn.example.invalid", size: 42, spoiler: false, description: null });
        return {
            id, guildId, channelId, content, attachments, type: MessageType.Default,
            stickers: new Map(), messageSnapshots: new Map(), components: [], editedTimestamp: 0,
            author: { bot: channelId === "dst", id: channelId === "dst" ? "wh" : "human", displayAvatarURL: () => "" },
            webhookId: channelId === "dst" ? "wh" : null, pinned: false, hasThread: false,
            delete: async () => removed.push(id),
        };
    }
    const source = new Map<string, ReturnType<typeof message>>();
    for (let i = 1; i <= count; i++) {
        source.set(String(i), message(String(i), "src", i === 1 ? "a".repeat(1999) + "🦙" + " b" : `file ${i}`, i === 1));
    }
    const dest = new Map<string, ReturnType<typeof message>>();
    const channel = (id: string) => ({
        id, guildId, guild: { roles: { everyone: {} } }, type: ChannelType.GuildText,
        isTextBased: () => true, isVoiceBased: () => false, isSendable: () => true, isThread: () => false,
        permissionsFor: () => ({ has: () => flags.access }), permissionOverwrites: { cache: new Collection() },
        createWebhook: async () => ({
            id: "wh", delete: async () => { flags.webhookRemoved = true; },
            send: async (payload: WebhookMessageCreateOptions) => {
                assert.deepEqual(payload.allowedMentions?.parse, []);
                assert.ok((payload.content?.length ?? 0) <= 2000);
                if (++flags.sent === failsAt) throw new Error("Upload failed");
                const id = String(500 + flags.sent);
                const sent = message(id, "dst", payload.content ?? "", !!payload.files?.length);
                dest.set(id, sent);
                return sent;
            },
        }),
        messages: {
            fetch: async (opts: { message?: string; limit: number; before: string; force: boolean; cache: boolean }) => {
                assert.equal(opts.cache, false);
                const messages = id === "src" ? source : dest;
                if (opts.message) {
                    assert.equal(opts.force, true);
                    return messages.get(opts.message) ?? null;
                }
                return new Map([...messages].reverse().filter(([key]) => BigInt(key) < BigInt(opts.before)).slice(0, opts.limit));
            },
        },
    });
    const entries = new Map();
    const store = {
        addEntry: (key: string, data: unknown, ms: number) => entries.set(key, { data, expiresAt: Date.now() + ms }),
        getEntry: (key: string) => entries.get(key), removeEntry: (key: string) => entries.delete(key),
    };
    Object.assign(holder, {
        getGuild: () => ({ id: guildId, members: { fetch: async () => staff, me: bot }, channels: { fetch: async (id: string) => channel(id) } }),
        getBot: () => ({ getTempDataStore: () => store }),
    });
    const event = (id = "prompt") => ({
        user: staff, inGuild: () => true, guildId, channelId: "src", memberPermissions: { has: () => flags.access },
        message: { id, flags: { has: (value: number) => value === MessageFlags.Ephemeral } },
        deferUpdate: async () => {}, editReply: async (payload: { content: string }) => replies.push(payload.content),
        reply: async (payload: { content: string }) => replies.push(payload.content),
    }) as unknown as ButtonInteraction;
    const prepare = async () => {
        const job = new Job(holder, { kind: "Copy" });
        const ticket = await copyMove(holder, job, staff.id, "src", "dst", "1", String(count));
        job.finish();
        ticket.prompt = "prompt";
        saveMoveConvoData(holder.getBot(), { userId: staff.id, channelId: "src", ticket });
        return ticket;
    };
    return { prepare, holder, event, source, dest, flags, replies, removed, entries };
}

test("the marked move can exceed the deletion limit and span pages. Confirm and Undo cannot both win", async () => {
    const f = setup(201);
    const ticket = await f.prepare();
    assert.equal(ticket.failed, 0);
    assert.ok(f.flags.webhookRemoved);
    assert.equal(ticket.copies.length, 201);
    assert.equal(ticket.copies[0].parts.length, 2);
    assert.equal(f.dest.get("502")!.content, "🦙 b");
    assert.doesNotMatch(JSON.stringify(ticket), /cdn\.example|world\.zip|file 2/);
    await Promise.all([finishMove(f.holder, f.event(), false), finishMove(f.holder, f.event(), true)]);
    assert.deepEqual(f.removed, [...f.source.keys()]);
});

test("one failed part disables confirmation for the entire move. Undo only removes copies with intact originals", async () => {
    const f = setup(4, 2);
    const ticket = await f.prepare();
    assert.equal(ticket.failed, 1);
    await finishMove(f.holder, f.event(), false);
    assert.deepEqual(f.removed, []);
    f.source.delete("2");
    await finishMove(f.holder, f.event(), true);
    assert.deepEqual(f.removed, ["501", "504", "505"]);
});

test("a changed, absent or pinned copy and modified source or file all preserve the originals", async () => {
    const f = setup(7);
    await f.prepare();
    f.dest.get("502")!.attachments.get("502")!.size++;
    f.dest.delete("503");
    f.dest.get("504")!.content = "new";
    f.source.get("4")!.editedTimestamp = 1;
    f.dest.get("506")!.webhookId = "someone else";
    f.source.get("6")!.pinned = true;
    await finishMove(f.holder, f.event(), false);
    assert.deepEqual(f.removed, ["7"]);
});

test("a stale or foreign move panel cannot confirm. The current moderator and both channels are checked again", async () => {
    const f = setup();
    await f.prepare();
    await finishMove(f.holder, f.event("old"), false);
    await finishMove(f.holder, Object.assign(f.event(), { user: { id: "someone else" } }), false);
    f.flags.access = false;
    const action = Object.assign(f.event(), { memberPermissions: { has: () => true } });
    await finishMove(f.holder, action, false);
    assert.deepEqual(f.removed, []);
    assert.match(f.replies.at(-1)!, /Manage Messages/);
    f.flags.access = true;
    await f.prepare();
    getOrMakeMoveConvoData(f.holder.getBot(), "operator", "src").endMessageId = "4";
    await finishMove(f.holder, f.event(), false);
    assert.deepEqual(f.removed, []);
    await f.prepare();
    for (const entry of f.entries.values()) entry.expiresAt = 1;
    await finishMove(f.holder, f.event(), false);
    assert.deepEqual(f.removed, []);
});
