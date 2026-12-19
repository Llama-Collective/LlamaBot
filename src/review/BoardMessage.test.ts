import "../testing/nativeStubs.js";
import assert from "node:assert/strict";
import test from "node:test";
import { ChannelType, RESTJSONErrorCodes } from "discord.js";
import { ConfigManager } from "../config/ConfigManager.js";
import { GuildConfigs } from "../config/GuildConfigs.js";
import type { GuildHolder } from "../GuildHolder.js";
import type { BoardRow } from "./ReviewBoard.js";
import { splitCustomId } from "../components/CustomIds.js";

const { boardCard, suggestionMenu, refreshBoard, refreshBoardIfDue } = await import("./BoardMessage.js");

function fixture() {
    const config = new ConfigManager("unused.json");
    config.setConfig(GuildConfigs.BOT_FEATURES, ["reviewBoard"]);
    config.setConfig(GuildConfigs.REVIEW_BOARD_CHANNEL_ID, "staff");
    const writes: string[] = [];
    config.saveConfig = async () => {
        writes.push("saved");
    };
    const channel = {
        type: ChannelType.GuildText,
        messages: {
            edit: async (id: string) => {
                writes.push("edit " + id);
            },
        },
        send: async () => {
            writes.push("send");
            await new Promise((resolve) => setImmediate(resolve));
            return { id: "board" };
        },
    };
    const holder = {
        getGuildId: () => "guild",
        getGuildFolder: () => ".",
        getConfigManager: () => config,
        getSubmissionsManager: () => ({ getSubmissionsList: async () => [] }),
        getGuild: () => ({ channels: { fetch: async () => channel } }),
    } as unknown as GuildHolder;
    return { holder, config, channel, writes };
}

test("the scheduled first board and a simultaneous explicit refresh post once, then edit that id", async () => {
    const { holder, config, writes } = fixture();
    refreshBoardIfDue(holder);
    await refreshBoard(holder, "staff");
    assert.deepEqual(writes, ["send", "saved", "edit board"]);
    assert.equal(config.getConfig(GuildConfigs.REVIEW_BOARD_MESSAGE_ID), "board");
});

test("only a missing board is replaced, and a disabled or moved board is left alone", async () => {
    const { holder, config, channel, writes } = fixture();
    config.setConfig(GuildConfigs.REVIEW_BOARD_MESSAGE_ID, "previous");
    channel.messages.edit = async () => {
        throw new Error("temporary failure");
    };
    await assert.rejects(refreshBoard(holder, "staff"), /temporary failure/);
    assert.equal(config.getConfig(GuildConfigs.REVIEW_BOARD_MESSAGE_ID), "previous");
    channel.messages.edit = async () => {
        throw { code: RESTJSONErrorCodes.UnknownMessage };
    };
    await refreshBoard(holder, "staff");
    await refreshBoard(holder, "old-channel");
    config.setConfig(GuildConfigs.BOT_FEATURES, []);
    await refreshBoard(holder, "staff");
    assert.deepEqual(writes, ["send", "saved"]);
});

const now = Date.now();
function review(i: number): BoardRow {
    const id = String(1500000000000000000n + BigInt(i));
    return {
        id,
        name: `Device ${i}`,
        url: `https://discord.com/channels/1500000000000000000/${id}`,
        category: "IS",
        turn: "reviewers",
        line: "Needs 1 more endorsement · then the author can publish",
        waitingSince: now - (i + 1) * 3_600_000,
        assignment: { id: null, since: null, seen: "new" },
        involved: [],
        reviewed: false,
        suggestions: [],
        needsEndorsement: true,
    };
}
const options = { assignments: true, workload: true, art: true };

test("the shared board fits two waiting reviews with no repeated instructions or pings and routes straight to the real controls", async () => {
    const result = await boardCard([review(0), review(3)], now, [], options);
    const embed = result.embeds[0].toJSON();
    assert.equal(embed.title, "Review board");
    assert.match(embed.description!, /^2 unassigned reviews\n\n\x60IS\x60  \*\*\[Device 3\]/);
    assert.match(embed.description!, /1 endorsement left  ·  4h\n\n/);
    assert.doesNotMatch(embed.description!, /then the author|No editor assigned|\/review/);
    assert.ok(embed.thumbnail?.url.includes("review.png"));
    assert.equal(result.files.length, 1);
    assert.deepEqual(result.allowedMentions.parse, []);
    assert.equal(result.components.length, 1);
    const row = JSON.parse(JSON.stringify(result.components[0])).components;
    assert.deepEqual(
        row.map((b: { label: string }) => b.label),
        ["Open queue", "My reviews", "Workload"]
    );
    const { getButtons } = await import("../components/buttons/index.js");
    for (const button of row) {
        const { id, args } = splitCustomId(button.custom_id);
        const handler = getButtons().find((c) => c.getID() === id);
        assert.ok(handler && handler.customId.read(args) !== null);
    }
    const quiet = await boardCard([], now, [], { assignments: false, workload: false, art: false });
    assert.equal(quiet.files.length, 0);
    assert.equal(quiet.embeds[0].toJSON().thumbnail, undefined);
    assert.equal(quiet.components[0].components.length, 1);
    assert.deepEqual(quiet.attachments, []);
});

test("a busy board keeps priority order, complete links, a remaining count, decisions and actionable maintenance", async () => {
    const many = Array.from({ length: 210 }, (_, i) => ({ ...review(i), name: "Example [broken] title ☀️".repeat(6) }));
    many[0].suggestions = [{ kind: "tag", text: "Use the Tileable tag", id: "first", evidence: "" }];
    const result = await boardCard(many, now, [{ title: "Archive health", lines: ["1 reported problem"] }], options);
    const body = result.embeds[0].toJSON().description!;
    assert.ok(body.length <= 4096);
    assert.equal(body.match(/discord\.com\/channels/g)?.length, 6);
    assert.ok(body.includes(many.at(-1)!.url) && !body.includes(many[0].url));
    assert.match(body, /204 more in the queue/);
    assert.match(body, /Use the Tileable tag[\s\S]*1 reported problem/);
    assert.equal(result.components.length, 2);
    assert.ok(JSON.stringify(result.components[0]).includes(many[0].id + ":first"));
});

test("more than 25 suggestions remain reachable without adding another row to the shared board", () => {
    const rows = Array.from({ length: 57 }, (_, i) => ({
        ...review(i),
        suggestions: [{ kind: "move", text: `Suggestion ${i}`, id: `s${i}`, evidence: "" }],
    }));
    const seen: string[] = [];
    for (let page = 1; page <= 3; page++) {
        const menu = suggestionMenu(rows, page)!.toJSON();
        assert.ok(menu.options.length <= 25);
        const values = menu.options.map((item) => item.value);
        if (page > 1) assert.ok(values.includes(`page:${page - 1}`));
        if (page < 3) assert.ok(values.includes(`page:${page + 1}`));
        seen.push(...values.filter((value) => !value.startsWith("page:")));
    }
    assert.deepEqual(
        seen,
        rows.map((row, i) => `${row.id}:s${i}`)
    );
});
