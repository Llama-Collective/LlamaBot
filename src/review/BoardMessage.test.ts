import "../testing/nativeStubs.js";
import assert from "node:assert/strict";
import test from "node:test";
import { ChannelType, RESTJSONErrorCodes } from "discord.js";
import { ConfigManager } from "../config/ConfigManager.js";
import { GuildConfigs } from "../config/GuildConfigs.js";
import type { GuildHolder } from "../GuildHolder.js";
import type { BoardRow } from "./ReviewBoard.js";
import { splitCustomId } from "../components/CustomIds.js";

const { boardCard, boardPages, writePages, suggestionMenu, refreshBoard, refreshBoardIfDue, markBoardDirty } = await import("./BoardMessage.js");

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

test("a review decision brings the chat refresh forward and further activity shares that edit", async () => {
    const { holder, writes } = fixture();
    await refreshBoard(holder, "staff");
    const now = Date.now();
    markBoardDirty(holder, now);
    refreshBoardIfDue(holder, now + 12_000);
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(writes, ["send", "saved"]);
    markBoardDirty(holder, now + 13_000, "review");
    markBoardDirty(holder, now + 14_000);
    markBoardDirty(holder, now + 15_000, "review");
    refreshBoardIfDue(holder, now + 18_000);
    await new Promise(resolve => setImmediate(resolve));
    refreshBoardIfDue(holder, now + 75_000);
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(writes, ["send", "saved", "edit board"]);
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
    assert.equal(embed.description, "2 unassigned reviews");
    const cards = result.embeds.slice(1).map((embed) => embed.toJSON());
    assert.deepEqual(
        cards.map((e) => e.title),
        ["IS  ·  Device 3", "IS  ·  Device 0"]
    );
    assert.equal(cards[0].url, review(3).url);
    assert.match(cards[0].description!, /1 endorsement left.*4h/);
    assert.doesNotMatch(cards[0].description!, /then the author|No editor assigned|\/review/);
    assert.match(embed.thumbnail!.url, /^attachment:\/\/llamabot-(board|pins|ledger)\.png$/);
    assert.equal(embed.thumbnail!.url, "attachment://" + result.files[0].name);
    assert.equal(result.files.length, 1);
    assert.deepEqual(result.allowedMentions.parse, []);
    assert.equal(result.components.length, 2);
    const picker = JSON.parse(JSON.stringify(result.components[1])).components[0];
    assert.equal(picker.custom_id, "rb-editors");
    assert.deepEqual(picker.options.map((o: { value: string }) => o.value), [review(3).id, review(0).id]);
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

test("the board changes art for overdue and empty queues, and rotates once a day", async () => {
    const day = 86_400_000;
    const start = Math.floor(now / day) * day;
    const icon = async (rows: BoardRow[], at = start) => (await boardCard(rows, at, [], options)).files[0].name;
    const active = [{ ...review(0), waitingSince: start - day }];
    const first = await icon(active);
    assert.equal(await icon(active, start + day - 1), first);
    assert.notEqual(await icon(active, start + day), first);
    assert.match((await icon([{ ...review(0), waitingSince: start - 9 * day }]))!, /^llamabot-(alarm|bell)\.png$/);
    assert.match((await icon([]))!, /^llamabot-(chalk|shades)\.png$/);
});

test("a busy board keeps priority order, complete links, a remaining count, decisions and actionable maintenance", async () => {
    const many = Array.from({ length: 210 }, (_, i) => ({ ...review(i), name: "Example [broken] title ☀️".repeat(6) }));
    many[0].suggestions = [{ kind: "tag", text: "Use the Tileable tag", id: "first", evidence: "" }];
    const pages = await boardPages(many, now, [{ title: "Archive health", lines: ["1 reported problem"] }], options);
    const result = pages[0];
    const body = result.embeds[0].toJSON().description!;
    assert.ok(body.length <= 4096);
    assert.equal(pages.length, 53);
    const urls = pages.flatMap((page) => page.embeds.map((embed) => embed.data.url).filter(Boolean));
    assert.deepEqual(urls, many.map((row) => row.url).reverse());
    assert.ok(pages.every((page) => page.embeds.length <= 5 && page.embeds.reduce((n, e) => n + e.length, 0) <= 6000));
    assert.ok(pages.slice(1).every((page) => !page.files.length && page.components.length === 2));
    for (const page of pages) {
        const options = JSON.parse(JSON.stringify(page.components.at(-1))).components[0].options as {label: string; value: string}[];
        assert.ok(options.every(o => o.label.length <= 100));
        assert.deepEqual(options.map(o => o.value),page.embeds.flatMap(e=>e.data.url ? [e.data.url.split("/").at(-1)] : []));
    }
    assert.match(body, /Use the Tileable tag[\s\S]*1 reported problem/);
    assert.equal(result.components.length, 3);
    assert.ok(JSON.stringify(result.components[0]).includes(many[0].id + ":first"));
});

test("one board card has a direct editor button on that page, absent when assignments are off", async () => {
    const { getButtons } = await import("../components/buttons/index.js");
    const { getMenus } = await import("../components/menus/index.js");
    const single = await boardCard([review(1)], now, [], options);
    const direct = JSON.parse(JSON.stringify(single.components[0])).components[0];
    assert.equal(direct.custom_id, "rb-editor|" + review(1).id);
    assert.equal(direct.label, "Assign editor");
    assert.ok(getButtons().some(c => c.getID() === "rb-editor" && "queuesTarget" in c && c.queuesTarget));
    for (const id of ["rb-editors","rb-assign"]) assert.ok(getMenus().some(c => c.getID() === id && "queuesTarget" in c && c.queuesTarget));
    const more = await boardPages([review(1),review(2),review(3),review(4),review(5)], now, [], options);
    assert.ok(JSON.stringify(more[1].components).includes("rb-editor|" + review(1).id));
    const off = await boardCard([review(1)], now, [], { ...options, assignments: false });
    assert.doesNotMatch(JSON.stringify(off.components), /rb-editor/);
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

test("continuations are reused, a missing middle shifts up, and a temporary failure never posts a duplicate", async () => {
    const { holder, config } = fixture();
    const rows = Array.from({ length: 11 }, (_, i) => review(i));
    const pages = await boardPages(rows, now, [], options);
    const ids: string[] = [];
    const visible = new Map<string, string>();
    const missing = new Set<string>();
    let fail = false;
    const channel = {
        send: async (page: (typeof pages)[number]) => {
            const id = String(1500000000000000100n + BigInt(ids.length));
            ids.push(id);
            visible.set(id, page.embeds[0].data.title!);
            return { id };
        },
        messages: {
            edit: async (id: string, page: (typeof pages)[number]) => {
                if (fail) throw new Error("unavailable");
                if (missing.has(id)) throw { code: RESTJSONErrorCodes.UnknownMessage };
                visible.set(id, page.embeds[0].data.title!);
            },
            fetch: async (id: string) => {
                if (missing.has(id)) throw { code: RESTJSONErrorCodes.UnknownMessage };
                return { id, channelId: "staff", embeds: [{ footer: { text: "Someone else’s post" } }] };
            },
        },
    } as unknown as Parameters<typeof writePages>[1];
    await writePages(holder, channel, "staff", pages);
    assert.equal(ids.length, 3);
    assert.equal(config.getConfig(GuildConfigs.REVIEW_BOARD_MESSAGE_ID), ids[0]);
    assert.deepEqual(config.getConfig(GuildConfigs.REVIEW_BOARD_PAGES).ids, ids.slice(1));
    await writePages(holder, channel, "staff", pages);
    assert.equal(ids.length, 3);
    fail = true;
    await assert.rejects(writePages(holder, channel, "staff", pages), /unavailable/);
    assert.equal(ids.length, 3);
    fail = false;
    missing.add(ids[1]);
    await writePages(holder, channel, "staff", pages);
    assert.deepEqual(config.getConfig(GuildConfigs.REVIEW_BOARD_PAGES).ids, [ids[2], ids[3]]);
    assert.equal(visible.get(ids[2]), pages[1].embeds[0].data.title);
    assert.equal(visible.get(ids[3]), pages[2].embeds[0].data.title);
    const remembered = new Map(visible);
    await writePages(holder, channel, "staff", pages.slice(0, 1));
    assert.deepEqual(config.getConfig(GuildConfigs.REVIEW_BOARD_PAGES).ids, []);
    assert.deepEqual(visible, remembered);
    config.setConfig(GuildConfigs.REVIEW_BOARD_CHANNEL_ID, "elsewhere");
    await writePages(holder, channel, "staff", pages);
    assert.equal(ids.length, 4);
});

test("a rich review shows a safe preview, credit, context, work remaining and working deep links", async () => {
    const row = review(4);
    const image = "https://cdn.discordapp.com/attachments/1234/5678/preview.png";
    row.preview = {
        image: image + "?ex=expired",
        designers: ["Sol"],
        tags: ["Tileable"],
        files: "2 × 2 × 1  ·  1 Crea session",
        testing: {record: "A".repeat(22), outcomes: "1 failed · 41 passed"},
        description: "The lamp shows whether the lever is on.",
        draft: row.url + "/1500000000000000010",
        checklist: row.url + "/1500000000000000011",
    };
    const result = await boardCard([row], now, [], options);
    const detail = result.embeds[1].toJSON();
    assert.equal(detail.thumbnail?.url, image);
    assert.match(detail.description!, /\[Crea tests\].*record\/\?r=A{22}.*1 failed · 41 passed/);
    assert.equal(detail.url, row.url);
    assert.match(detail.description!, /By Sol.*Tileable[\s\S]*The lamp[\s\S]*2 × 2 × 1[\s\S]*1 endorsement left/);
    assert.match(detail.description!, /\[Draft\]\(<https:\/\/discord.com\/channels.*\[Checklist\]/);
    for (const url of ["https://example.invalid/private.png", image.replace("preview", "SPOILER_preview")]) {
        row.preview.image = url;
        assert.equal((await boardCard([row], now, [], options)).embeds[1].toJSON().thumbnail, undefined);
    }
});
