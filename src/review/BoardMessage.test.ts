import "../testing/nativeStubs.js";
import assert from "node:assert/strict";
import test from "node:test";
import { ChannelType, ComponentType, MessageFlags, RESTJSONErrorCodes, type APIButtonComponentWithCustomId, type APIButtonComponentWithURL } from "discord.js";
import { screenText } from "../testing/ScreenText.js";
import { checkComponents } from "../ui/DiscordLimits.js";
import { messageFlags } from "../ui/Outbound.js";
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
        claim: { revision: "1500000000000000099", stamp: "none:0" },
        involved: [],
        reviewed: false,
        suggestions: [],
        needsEndorsement: true,
    };
}
const options = { assignments: true, workload: true, art: true };

type Board = Awaited<ReturnType<typeof boardCard>>;
function actions(page: Board) {
    checkComponents(page.components, "v2");
    return page.components[0].toJSON().components.flatMap(row => row.type === ComponentType.ActionRow
        ? [row.components.filter((button): button is APIButtonComponentWithCustomId | APIButtonComponentWithURL =>
            button.type === ComponentType.Button && !("sku_id" in button))] : []);
}

test("all queue tools appear once above the reviews and each action names its own target", async () => {
    const result = await boardCard([review(0), review(3)], now, [], options);
    assert.equal(result.flags, MessageFlags.IsComponentsV2);
    const visible = screenText(result);
    assert.match(visible, /^## Review board\n2 unassigned reviews\n[\s\S]*Browse queue/);
    assert.match(visible, /IS  ·  \[Device 3\].*\n.*1 endorsement left.*Waiting 4 hours/);
    assert.ok(visible.indexOf("Device 3") < visible.indexOf("Device 0"));
    assert.doesNotMatch(visible, /then the author|No editor assigned|\/review /);
    assert.equal(result.files[0].name, "llamabot-icon-board.png");
    assert.ok(JSON.stringify(result.components).includes("attachment://" + result.files[0].name));
    assert.equal(result.files.length, 1);
    assert.deepEqual(result.allowedMentions.parse, []);
    const [toolbar, ...rows] = actions(result);
    assert.deepEqual(toolbar.map(b => b.label), ["Browse queue", "Assigned to me", "Editor workload"]);
    const { getButtons } = await import("../components/buttons/index.js");
    for (const button of [toolbar, ...rows].flat()) {
        if (!("custom_id" in button)) continue;
        const { id, args } = splitCustomId(button.custom_id);
        const handler = getButtons().find((c) => c.getID() === id);
        assert.ok(handler && handler.customId.read(args) !== null);
    }
    assert.equal(rows.length, 2);
    for (const [i, row] of rows.entries()) {
        const target = review(i ? 0 : 3);
        assert.deepEqual(row.map(b => b.label), ["Open thread", "Claim for myself", "Choose editor"]);
        assert.deepEqual(row.map(b => "custom_id" in b ? b.custom_id : "url" in b && b.url),
            [target.url, `review-queue|claim:${target.id}/${target.claim!.revision}/none:0`, "rb-editor|" + target.id]);
    }
    const quiet = await boardCard([], now, [], { assignments: false, workload: false, art: false });
    assert.equal(quiet.files.length, 0);
    assert.equal(actions(quiet)[0].length, 1);
    assert.deepEqual(quiet.attachments, []);
});

test("the board icon changes only when the queue becomes overdue or empty", async () => {
    const day = 86_400_000;
    const start = Math.floor(now / day) * day;
    const icon = async (rows: BoardRow[], at = start) => (await boardCard(rows, at, [], options)).files[0].name;
    const active = [{ ...review(0), waitingSince: start - day }];
    const first = await icon(active);
    assert.equal(await icon(active, start + day - 1), first);
    assert.equal(await icon(active, start + day), first);
    assert.equal(await icon([{ ...review(0), waitingSince: start - 9 * day }]), "llamabot-icon-overdue.png");
    assert.equal(await icon([]), "llamabot-icon-clear.png");
});

test("four fully illustrated reviews, all four actions each and both header rows fit without cutting links", async () => {
    const rows = Array.from({ length: 4 }, (_, i) => {
        const row = review(i);
        row.name = "Example [title]".repeat(50);
        row.line = "Review".repeat(60);
        row.preview = {
            image: `https://cdn.discordapp.com/attachments/1234/5678/preview${i}.png`,
            draft: row.url + "/1500000000000000010", checklist: row.url + "/1500000000000000011",
            testing: { record: "A".repeat(22), outcomes: "Failed".repeat(100) },
            change: { subject: "Files", at: now, url: row.url + "/1500000000000000012" },
            designers: ["Long".repeat(100)], description: "Example".repeat(100), tags: ["Tileable"],
        };
        return row;
    });
    rows[0].suggestions = [{ kind: "tag", text: "Use the Tileable tag", id: "first", evidence: "" }];
    const board = await boardCard(rows, now, [{ title: "Maintenance", lines: ["x".repeat(600)] }], options);
    assert.equal(actions(board).filter(row => row.length === 4).length, 4);
    for (const row of rows) {
        assert.ok(screenText(board).includes(`[Files updated](<${row.preview!.change!.url}>)`));
        assert.ok(JSON.stringify(board.components).includes(row.preview!.image!));
    }
    assert.ok(JSON.stringify(board.components).includes("rb-sg"));
});

test("a shrinking board retires its old continuations and leaves a V2 notice if Discord refuses deletion", async () => {
    const { holder, config } = fixture();
    const pages = await boardPages(Array.from({ length: 13 }, (_, i) => review(i)), now, [], options);
    const ids = pages.map((_, i) => String(1500000000000000100n + BigInt(i)));
    config.setConfig(GuildConfigs.REVIEW_BOARD_MESSAGE_ID, ids[0]);
    config.setConfig(GuildConfigs.REVIEW_BOARD_PAGES, { channel: "staff", board: ids[0], ids: ids.slice(1) });
    Object.assign(holder, { getBot: () => ({ client: { user: { id: "bot" } } }) });
    const deleted: string[] = [], edits: string[] = [];
    const channel = { messages: {
        edit: async () => {},
        fetch: async (id: string) => ({
            id, channelId: "staff", guildId: "guild", author: { id: "bot" }, pinned: id === ids[1],
            embeds: [], components: pages[ids.indexOf(id)].components.map(c => c.toJSON()),
            flags: { has: (flag: number) => flag === MessageFlags.IsComponentsV2 },
            delete: async () => { if (id === ids[3]) throw new Error("unavailable"); deleted.push(id); },
            edit: async (options: Board) => {
                assert.equal(options.flags, MessageFlags.IsComponentsV2);
                assert.ok(!("content" in options));
                edits.push(screenText(options));
            },
        }),
    } } as unknown as Parameters<typeof writePages>[1];
    await writePages(holder, channel, "staff", pages.slice(0, 1));
    assert.deepEqual(deleted, [ids[2]]);
    assert.deepEqual(edits, ["These reviews have moved up to the main board."]);
    assert.deepEqual(config.getConfig(GuildConfigs.REVIEW_BOARD_PAGES).ids, []);
});

test("a busy board keeps priority order, complete links, a remaining count, decisions and actionable maintenance", async () => {
    const many = Array.from({ length: 210 }, (_, i) => ({ ...review(i), name: "Example [broken] title ☀️".repeat(6) }));
    many[0].suggestions = [{ kind: "tag", text: "Use the Tileable tag", id: "first", evidence: "" }];
    const pages = await boardPages(many, now, [{ title: "Archive health", lines: ["1 reported problem"] }], options);
    const result = pages[0];
    assert.equal(pages.length, 53);
    const urls = pages.flatMap(page => actions(page).flatMap(row => row.flatMap(b => "url" in b ? [b.url] : [])));
    assert.deepEqual(urls, many.map(row => row.url).reverse());
    assert.ok(pages.slice(1).every(page => !page.files.length && !/Browse queue|Assigned to me|Editor workload/.test(screenText(page))));
    for (const page of pages) {
        const body = JSON.stringify(page.components);
        assert.doesNotMatch(body, /rb-editors/);
        for (const row of actions(page)) {
            if (row[0]?.label !== "Open thread") continue;
            const first = row[0];
            assert.ok("url" in first);
            assert.ok(JSON.stringify(row).includes("rb-editor|" + first.url.split("/").at(-1)));
        }
    }
    assert.match(screenText(result), /Use the Tileable tag[\s\S]*1 reported problem/);
    assert.ok(JSON.stringify(result.components).includes(many[0].id + ":first"));
});

test("one board card has a direct editor button on that page, absent when assignments are off", async () => {
    const { getButtons } = await import("../components/buttons/index.js");
    const { getMenus } = await import("../components/menus/index.js");
    const single = await boardCard([review(1)], now, [], options);
    const direct = actions(single)[1].at(-1)!;
    assert.ok("custom_id" in direct && direct.custom_id === "rb-editor|" + review(1).id);
    assert.equal(direct.label, "Choose editor");
    assert.ok(getButtons().some(c => c.getID() === "rb-editor" && "queuesTarget" in c && c.queuesTarget));
    for (const id of ["rb-editors","rb-assign"]) assert.ok(getMenus().some(c => c.getID() === id && "queuesTarget" in c && c.queuesTarget));
    const more = await boardPages([review(1),review(2),review(3),review(4),review(5)], now, [], options);
    assert.ok(JSON.stringify(more[1].components).includes("rb-editor|" + review(1).id));
    const off = await boardCard([review(1)], now, [], { ...options, assignments: false });
    assert.doesNotMatch(JSON.stringify(off.components), /rb-editor|claim:|Assigned to me|workload/);
    const assigned = review(1);
    assigned.assignment!.id = "1500000000000000001";
    const taken = await boardCard([assigned], now, [], options);
    assert.doesNotMatch(screenText(taken), /Claim/);
    assert.match(screenText(taken), /Editor <@1500000000000000001>[\s\S]*Choose editor/);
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
            assert.equal(messageFlags(page.flags), MessageFlags.IsComponentsV2 | MessageFlags.SuppressNotifications);
            visible.set(id, screenText(page));
            return { id };
        },
        messages: {
            edit: async (id: string, page: (typeof pages)[number]) => {
                if (fail) throw new Error("unavailable");
                if (missing.has(id)) throw { code: RESTJSONErrorCodes.UnknownMessage };
                assert.equal(messageFlags(page.flags), MessageFlags.IsComponentsV2);
                assert.ok("content" in page && page.content === null);
                assert.ok("embeds" in page && Array.isArray(page.embeds) && !page.embeds.length);
                visible.set(id, screenText(page));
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
    assert.equal(visible.get(ids[2]), screenText(pages[1]));
    assert.equal(visible.get(ids[3]), screenText(pages[2]));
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
    const detail = screenText(result);
    assert.ok(JSON.stringify(result.components).includes(JSON.stringify(image)));
    assert.match(detail, /\[Crea tests\].*record\/\?r=A{22}.*1 failed · 41 passed/);
    assert.ok(detail.includes(row.url));
    assert.match(detail, /1 endorsement left[\s\S]*By Sol.*Tileable.*2 × 2 × 1[\s\S]*The lamp/);
    const links = actions(result)[1];
    assert.deepEqual(links.map(b => b.label), ["Open draft", "Checklist", "Claim for myself", "Choose editor"]);
    assert.deepEqual(links.flatMap(b => "url" in b ? [b.url] : []), [row.preview.draft, row.preview.checklist]);
    for (const url of ["https://example.invalid/private.png", image.replace("preview", "SPOILER_preview")]) {
        row.preview.image = url;
        assert.doesNotMatch(JSON.stringify((await boardCard([row], now, [], options)).components), /preview\.png/);
    }
});
