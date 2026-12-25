import assert from "node:assert/strict";
import { test } from "node:test";
import { ChannelType, PermissionFlagsBits } from "discord.js";
import "../testing/nativeStubs.js";

const { CREA_APP_URL, creaRole, grantLink, threadSnapshot } = await import("./CreaClient.js");
const { getCreaURL } = await import("../utils/attachments/AttachmentMessages.js");
const { SubmissionConfigs } = await import("../submissions/SubmissionConfigs.js");
const { GuildConfigs } = await import("../config/GuildConfigs.js");

const OWNER = "239078039831445503", CO_AUTHOR = "239078039831445505", ENDORSER = "239078039831445506", EDITOR = "239078039831445507", STRANGER = "239078039831445508";
const ENDORSE_ROLE = "1400000000000000001", EDITOR_ROLE = "1400000000000000002";

function submission() {
    const guildConfig = new Map<string, unknown>([[GuildConfigs.ENDORSE_ROLE_IDS.id, [ENDORSE_ROLE]], [GuildConfigs.EDITOR_ROLE_IDS.id, [EDITOR_ROLE]]]);
    const guildHolder = { getConfigManager: () => ({ getConfig: (config: { id: string; default: unknown }) => guildConfig.get(config.id) ?? config.default }) };
    const authors = [{ type: "discord-in-server", id: CO_AUTHOR }, { type: "discord-in-server", id: STRANGER, dontDisplay: true }];
    return {
        getGuildHolder: () => guildHolder,
        getConfigManager: () => ({ getConfig: (config: { id: string }) => config.id === SubmissionConfigs.AUTHORS.id ? authors : null }),
    } as any;
}

function interaction(user: string, roles: string[] = [], permissions: bigint[] = []) {
    return {
        user: { id: user },
        member: { user: { id: user }, roles: { cache: new Set(roles) } },
        channel: { isThread: () => true, ownerId: OWNER },
        memberPermissions: { has: (flag: bigint) => permissions.includes(flag) },
        inGuild: () => true,
        inCachedGuild: () => true,
    } as any;
}

test("roles follow the bot's own checks, highest first, and everyone else gets none", () => {
    assert.equal(creaRole(interaction(OWNER), submission()), "author");
    assert.equal(creaRole(interaction(CO_AUTHOR), submission()), "author");
    assert.equal(creaRole(interaction(ENDORSER, [ENDORSE_ROLE]), submission()), "endorser");
    assert.equal(creaRole(interaction(EDITOR, [EDITOR_ROLE, ENDORSE_ROLE]), submission()), "editor");
    assert.equal(creaRole(interaction(STRANGER, [], [PermissionFlagsBits.ManageMessages]), submission()), "moderator");
    assert.equal(creaRole(interaction(STRANGER, [], [PermissionFlagsBits.Administrator]), submission()), "admin");
    // A hidden author is not an author here, as in the bot's other checks.
    assert.equal(creaRole(interaction(STRANGER), submission()), null);
});

test("a testing link adds only a signed grant fragment to the configured Crea address", () => {
    const url = new URL(grantLink("v1.abc.def"));
    assert.equal(url.hash, "#grant=v1.abc.def");
    url.hash = "";
    const app = new URL(CREA_APP_URL);
    app.hash = "";
    assert.equal(url.href, app.href);
});

test("a viewer link carries just the encoded file, preserving its own query and spaces", () => {
    const file = "https://raw.githubusercontent.com/example/archive/main/my sorter.litematic?a=1&b=2";
    const link = new URL(getCreaURL(file));
    assert.equal(link.origin, "https://crea.llamamc.org");
    assert.deepEqual([...link.searchParams], [["url", new URL(file).href]]);
    assert.equal(link.hash, "");
    const longFile = `https://example.org/${"a".repeat(490)}.schem`;
    assert.equal(getCreaURL(longFile), `https://llamamc.org/renderer?url=${longFile}`);
});

test("a thread snapshot is oldest first, people only, in the fields Crea reads", async () => {
    const message = (id: string, bot: boolean, text: string, edited: boolean) => ({
        id, author: { id: OWNER, bot, displayName: "Owner", username: "owner" }, member: null, system: false, createdTimestamp: Number(id.slice(-4)),
        content: text, attachments: new Map([["a", { name: "clip.mp4" }]]), editedTimestamp: edited ? 1 : null,
    });
    const pages = [new Map([["1400000000000000003", message("1400000000000000003", false, "third", true)], ["1400000000000000002", message("1400000000000000002", true, "bot", false)], ["1400000000000000001", message("1400000000000000001", false, "first", false)]])];
    const channel = { type: ChannelType.PublicThread, messages: { fetch: async () => pages.shift() ?? new Map() } } as any;
    const snapshot = await threadSnapshot(channel);
    assert.deepEqual(snapshot.map(entry => entry.text), ["first", "third"]);
    assert.deepEqual(Object.keys(snapshot[0]).sort(), ["at", "attachments", "author", "edited", "id", "name", "text"]);
    assert.deepEqual([snapshot[1].edited, snapshot[1].attachments, snapshot[1].name], [true, ["clip.mp4"], "Owner"]);
});
