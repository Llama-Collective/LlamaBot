import "../testing/nativeStubs.js";
import assert from "node:assert/strict";
import test from "node:test";
import { RESTJSONErrorCodes, type APIEmbed } from "discord.js";
import { GuildConfigs } from "../config/GuildConfigs.js";
import { BotStateConfigs, isoWeek } from "../features/BotState.js";
import { fakeGuild } from "../testing/FakeGuild.js";

const { staffDigestIfDue } = await import("./StaffDigest.js");
const start = Date.UTC(2027, 0, 1);
const monday = Date.UTC(2027, 0, 4);

function fixture() {
    const holder = fakeGuild(["reviewBoard"]);
    const config = holder.getConfigManager();
    config.setConfig(GuildConfigs.DIGEST_CHANNEL_ID, "board");
    config.setConfig(GuildConfigs.REVIEW_BOARD_CHANNEL_ID, "board");
    const state = holder.getBotState();
    state.saveConfig = async () => {};
    const sent: string[] = [], edits: string[] = [];
    const controls = { fail: false, missing: false, author: "bot", title: "Weekly staff digest · 2026-W53" };
    const channel = (id: string) => ({
        id, isSendable: () => true,
        send: async (data: { embeds: APIEmbed[] }) => {
            sent.push(id + "/" + data.embeds[0].title);
            return { id: `message-${sent.length}` };
        },
        messages: {
            fetch: async ({ message }: { message: string }) => {
                if (controls.missing) throw { code: RESTJSONErrorCodes.UnknownMessage };
                return {
                    id: message, channelId: id, guildId: holder.getGuildId(), author: { id: controls.author },
                    embeds: [{ title: controls.title }], content: "",
                    edit: async (data: { embeds: APIEmbed[] }) => {
                        if (controls.fail) throw new Error("unavailable");
                        edits.push(message + "/" + data.embeds[0].title);
                    },
                };
            },
        },
    });
    Object.assign(holder, {
        getGuild: () => ({ channels: { fetch: async (id: string) => channel(id) } }),
        getGuildFolder: () => ".",
        getSubmissionsManager: () => ({ getSubmissionsList: async () => [] }),
        getBot: () => ({ client: { user: { id: "bot" } } }),
    });
    return { holder, config, sent, edits, controls, state, read: () => state.getConfig(BotStateConfigs.REVIEW_STATE) };
}

test("one board digest survives concurrent runs and the ISO week boundary at the same URL", async () => {
    const f = fixture();
    await Promise.all([staffDigestIfDue(f.holder, start), staffDigestIfDue(f.holder, start)]);
    await Promise.all([staffDigestIfDue(f.holder, monday), staffDigestIfDue(f.holder, monday)]);
    assert.deepEqual(f.sent, ["board/Weekly staff digest · 2026-W53"]);
    assert.deepEqual(f.edits, ["message-1/Weekly staff digest · 2027-W01"]);
    assert.deepEqual(f.read()?.boardDigest, { channelId: "board", messageId: "message-1", week: isoWeek(monday) });
});

test("a transient failure retries the existing digest and only a deleted message is replaced", async t => {
    const f = fixture();
    t.mock.method(console, "error", () => {});
    await staffDigestIfDue(f.holder, start);
    f.controls.fail = true;
    await staffDigestIfDue(f.holder, monday);
    assert.equal(f.sent.length, 1);
    assert.equal(f.read()?.digestWeek, isoWeek(monday));
    assert.equal(f.read()?.boardDigest?.week, isoWeek(start));
    f.controls.fail = false;
    await staffDigestIfDue(f.holder, monday);
    assert.equal(f.edits.length, 1);
    f.controls.missing = true;
    await staffDigestIfDue(f.holder, monday + 7 * 86_400_000);
    assert.equal(f.sent.length, 2);
    assert.equal(f.read()?.boardDigest?.messageId, "message-2");
});

test("board digests leave unrelated messages and dedicated digest channels alone", async t => {
    const f = fixture();
    t.mock.method(console, "error", () => {});
    await staffDigestIfDue(f.holder, start);
    f.controls.author = "another user";
    await staffDigestIfDue(f.holder, monday);
    f.controls.author = "bot";
    f.controls.title = "Testing Guide Suggestion";
    await staffDigestIfDue(f.holder, monday);
    assert.equal(f.sent.length, 1);
    assert.equal(f.edits.length, 0);
    f.config.setConfig(GuildConfigs.DIGEST_CHANNEL_ID, "separate");
    for (const weeks of [1, 1, 2]) await staffDigestIfDue(f.holder, monday + weeks * 7 * 86_400_000);
    assert.equal(f.sent.filter(line => line.startsWith("separate/")).length, 2);
    assert.equal(f.edits.length, 0);
});
