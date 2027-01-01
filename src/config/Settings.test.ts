import assert from "node:assert/strict";
import { test } from "node:test";
import { ChannelType } from "discord.js";
import { ConfigManager } from "./ConfigManager.js";
import { GuildConfigs } from "./GuildConfigs.js";
import {
    CONFIG_SETTINGS, SETTINGS, type SettingContext, featureSettingFor, describeSettings, findConfigSetting, parseBoolean,
    parseChannelReference, parseEnum, parseEnumList, parseInteger, parseRoleReference, parseText, setConfigChoices,
    unknownConfigProblem,
} from "./Settings.js";

const TEXT_CHANNEL = "123456789012345678";
const FORUM_CHANNEL = "123456789012345679";

/** A guild config that is never loaded or saved: values live in memory only. */
const store = () => new ConfigManager("settings-test-never-written.json");

/** A guild with one text channel and one forum, counting command redeploys. */
function guild(): { ctx: SettingContext; redeploys: () => number } {
    const channels = new Map([
        [TEXT_CHANNEL, { id: TEXT_CHANNEL, type: ChannelType.GuildText }],
        [FORUM_CHANNEL, { id: FORUM_CHANNEL, type: ChannelType.GuildForum }],
    ]);
    let redeploys = 0;
    const ctx: SettingContext = {
        fetchChannel: async id => channels.get(id) ?? null,
        redeployCommands: () => { redeploys++; },
    };
    return { ctx, redeploys: () => redeploys };
}

const context = (): SettingContext => guild().ctx;

function setting(name: string) {
    const found = findConfigSetting(name);
    assert.ok(found, `no setting ${name}`);
    return found;
}

test("booleans are true or false in any case, nothing else", () => {
    assert.equal(parseBoolean("true"), true);
    assert.equal(parseBoolean("FALSE"), false);
    assert.equal(parseBoolean("True"), true);
    assert.equal(parseBoolean(" true"), undefined);
    assert.equal(parseBoolean("yes"), undefined);
    assert.equal(parseBoolean(""), undefined);
});

test("integers are read with Number, as setconfig always did, within bounds", () => {
    assert.equal(parseInteger("3", { min: 0 }), 3);
    assert.equal(parseInteger(" 3 ", { min: 0 }), 3);
    assert.equal(parseInteger("1e2", { min: 0 }), 100);
    assert.equal(parseInteger("", { min: 0 }), 0);
    assert.equal(parseInteger("-1", { min: 0 }), undefined);
    assert.equal(parseInteger("1.5"), undefined);
    assert.equal(parseInteger("abc"), undefined);
    assert.equal(parseInteger("11", { min: 0, max: 10 }), undefined);
    assert.equal(parseInteger("10", { min: 0, max: 10 }), 10);
});

test("text is trimmed, not empty and bounded", () => {
    assert.equal(parseText("  hello ", 10), "hello");
    assert.equal(parseText("   ", 10), undefined);
    assert.equal(parseText("x".repeat(11), 10), undefined);
});

test("channel and role references take a mention or an id; empty, clear and none clear them", () => {
    assert.equal(parseChannelReference(`<#${TEXT_CHANNEL}>`), TEXT_CHANNEL);
    assert.equal(parseChannelReference(` ${TEXT_CHANNEL} `), TEXT_CHANNEL);
    assert.equal(parseChannelReference("None"), "");
    assert.equal(parseChannelReference("clear"), "");
    assert.equal(parseChannelReference("  "), "");
    assert.equal(parseChannelReference("#general"), undefined);
    assert.equal(parseChannelReference("1234"), undefined);
    assert.equal(parseChannelReference(`<@&${TEXT_CHANNEL}>`), undefined);
    assert.equal(parseRoleReference(`<@&${TEXT_CHANNEL}>`), TEXT_CHANNEL);
    assert.equal(parseRoleReference(TEXT_CHANNEL), TEXT_CHANNEL);
    assert.equal(parseRoleReference(`<#${TEXT_CHANNEL}>`), undefined);
});

test("enums match in any case; enum lists keep the listed order, once each", () => {
    const values = ["alpha", "beta", "gamma"] as const;
    assert.equal(parseEnum(" Beta ", values), "beta");
    assert.equal(parseEnum("delta", values), undefined);
    assert.deepEqual(parseEnumList("gamma, alpha gamma", values), ["alpha", "gamma"]);
    assert.deepEqual(parseEnumList("none", values), []);
    assert.deepEqual(parseEnumList("", values), []);
    assert.equal(parseEnumList("alpha, delta", values), undefined);
});

test("setconfig offers the same choices, in the same order, and refuses unknown names in the same words", () => {
    assert.deepEqual(setConfigChoices(), [
        { name: "Auto-join server links", value: "autojoin" },
        { name: "Auto-lookup post codes", value: "autolookup" },
        { name: "Minimum endorsements required", value: "minendorsements" },
        { name: "Helper role threshold", value: "helperrolethreshold" },
        { name: "Conversational LLM enabled", value: "llmenabled" },
        { name: "Conversational LLM channel", value: "llmchannel" },
        { name: "Editor rotation enabled", value: "editorrotation" },
        { name: "Self endorsement disallowed", value: "selfendorsementdisallowed" },
    ]);
    assert.equal(unknownConfigProblem(), "Invalid config name. Valid options: autojoin, autolookup, minendorsements, helperrolethreshold, llmenabled, llmchannel, editorrotation, selfendorsementdisallowed.");
    // Accepted by name as before, though never offered.
    assert.equal(setting("acknowledgethanks").offered, false);
    // Settings with their own command are not setconfig names.
    assert.equal(findConfigSetting("website"), undefined);
    assert.equal(findConfigSetting("nonsense"), undefined);
});

test("every setting is listed once, stored under a GuildConfigs key, and set by admins", () => {
    const names = SETTINGS.map(s => s.name);
    assert.equal(new Set(names).size, names.length);
    const keys = new Set(Object.values(GuildConfigs).map(config => config.id));
    for (const s of SETTINGS) {
        assert.ok(keys.has(s.key), `${s.name} is stored under unknown key ${s.key}`);
        assert.equal(s.setBy, "admin");
        assert.ok(s.label.length > 0 && s.label.length <= 100, `${s.name} label`);
    }
    assert.ok(setConfigChoices().length <= 25);
});

test("Discord offers the settings of enabled features only, keeping switches in setfeature", () => {
    const config = store();
    const names = () => setConfigChoices(config).map(item => item.value);
    assert.deepEqual(setConfigChoices(config), setConfigChoices());
    config.setConfig(GuildConfigs.BOT_FEATURES, ["panel", "reviewBoard", "editorAssignments"]);
    assert.ok(names().includes("reviewboardchannel") && names().includes("digestchannel"));
    assert.ok(!names().includes("guidedigestchannel"));
    assert.ok(!names().includes("guideforumchannel"));
    assert.match(unknownConfigProblem(config), /reviewboardchannel/);
    config.setConfig(GuildConfigs.BOT_FEATURES, ["panel", "reviewBoard", "archiveHealth", "testingGuides", "submissionAgent"]);
    assert.ok(names().includes("guidedigestchannel") && names().includes("guidemaintainerrole") && names().includes("agentmonthlytokens"));
    assert.ok(names().includes("guideforumchannel"));
    assert.ok(!names().includes("testingGuides") && !names().includes("reviewBoard") && !names().includes("acknowledgethanks"));
    assert.ok(names().length <= 25);
});

test("defaults are the GuildConfigs defaults", () => {
    const empty = store();
    const shown = (name: string) => SETTINGS.find(s => s.name === name);
    assert.equal(shown("autojoin")?.defaultText, "on");
    assert.equal(shown("autolookup")?.defaultText, "on");
    assert.equal(shown("minendorsements")?.defaultText, "1");
    assert.equal(shown("helperrolethreshold")?.defaultText, "5");
    assert.equal(shown("llmenabled")?.defaultText, "off");
    assert.equal(shown("llmchannel")?.defaultText, "not set");
    assert.equal(shown("editorrotation")?.defaultText, "off");
    assert.equal(shown("selfendorsementdisallowed")?.defaultText, "off");
    assert.equal(shown("acknowledgethanks")?.defaultText, "off");
    assert.equal(shown("testWithCrea")?.defaultText, "off");
    assert.equal(shown("altthreshold")?.defaultText, "7 days");
    for (const s of SETTINGS) assert.equal(s.currentText(empty), s.defaultText, s.name);
});

test("a boolean setting stores the value and confirms publicly in the old words", async () => {
    const config = store();
    const ok = await setting("autojoin").set("FALSE", config, context());
    assert.deepEqual(ok, { ok: true, reply: "Set `autojoin` to disabled.", visibility: "public" });
    assert.equal(config.getConfig(GuildConfigs.AUTOJOIN_ENABLED), false);
    const refused = await setting("autojoin").set("maybe", config, context());
    assert.deepEqual(refused, { ok: false, problem: "Provide a boolean value (true/false) for this config." });
    assert.equal(config.getConfig(GuildConfigs.AUTOJOIN_ENABLED), false);
    assert.deepEqual(await setting("acknowledgethanks").set("true", config, context()), { ok: true, reply: "Set `acknowledgethanks` to enabled.", visibility: "public" });
    assert.equal(config.getConfig(GuildConfigs.ACKNOWLEDGE_THANKS), true);
});

test("integer settings refuse negatives in their own words and confirm under their old names", async () => {
    const config = store();
    assert.deepEqual(await setting("minendorsements").set("-1", config, context()), { ok: false, problem: "Provide a non-negative integer for minimum endorsements." });
    assert.equal(config.isConfigSet(GuildConfigs.MIN_ENDORSEMENTS_REQUIRED), false);
    assert.deepEqual(await setting("minendorsements").set("3", config, context()), { ok: true, reply: "Set `minEndorsements` to 3.", visibility: "public" });
    assert.equal(config.getConfig(GuildConfigs.MIN_ENDORSEMENTS_REQUIRED), 3);
    assert.deepEqual(await setting("helperrolethreshold").set("x", config, context()), { ok: false, problem: "Provide a non-negative integer for the helper role threshold." });
    assert.deepEqual(await setting("helperrolethreshold").set("0", config, context()), { ok: true, reply: "Set `helperRoleThreshold` to 0.", visibility: "public" });
    assert.equal(config.getConfig(GuildConfigs.HELPER_ROLE_THRESHOLD), 0);
});

test("the LLM channel takes a text channel, can be cleared, and refuses others", async () => {
    const config = store();
    const llm = setting("llmchannel");
    assert.deepEqual(await llm.set(`<#${TEXT_CHANNEL}>`, config, context()), { ok: true, reply: `Set conversational LLM channel to <#${TEXT_CHANNEL}>.`, visibility: "public" });
    assert.equal(config.getConfig(GuildConfigs.CONVERSATIONAL_LLM_CHANNEL), TEXT_CHANNEL);
    assert.deepEqual(await llm.set(FORUM_CHANNEL, config, context()), { ok: false, problem: "Conversational LLM channel must be a text channel." });
    assert.deepEqual(await llm.set("999999999999999999", config, context()), { ok: false, problem: "Conversational LLM channel must be a text channel." });
    assert.deepEqual(await llm.set("general", config, context()), { ok: false, problem: "Provide a valid text channel mention or ID for this config." });
    assert.equal(config.getConfig(GuildConfigs.CONVERSATIONAL_LLM_CHANNEL), TEXT_CHANNEL);
    assert.deepEqual(await llm.set(" none ", config, context()), { ok: true, reply: "Cleared the conversational LLM channel.", visibility: "public" });
    assert.equal(config.getConfig(GuildConfigs.CONVERSATIONAL_LLM_CHANNEL), "");
});

test("a guide forum cannot reuse the dictionary, a submission forum or an archive category", async () => {
    const config = store(), forum = setting("guideforumchannel");
    assert.equal((await forum.set(TEXT_CHANNEL, config, context())).ok, false);
    for (const key of [GuildConfigs.DICTIONARY_CHANNEL_ID, GuildConfigs.SUBMISSION_CHANNEL_ID]) {
        config.setConfig(key, FORUM_CHANNEL);
        assert.equal((await forum.set(FORUM_CHANNEL, config, context())).ok, false);
        config.setConfig(key, "");
    }
    config.setConfig(GuildConfigs.ARCHIVE_CATEGORY_IDS, ["archive"]);
    assert.equal((await forum.set(FORUM_CHANNEL, config, { ...context(), fetchChannel: async id => ({
        id, type: ChannelType.GuildForum, parentId: "archive",
    }) })).ok, false);
    assert.equal(config.getConfig(GuildConfigs.GUIDE_FORUM_ID), "");
    assert.equal((await forum.set(FORUM_CHANNEL, config, context())).ok, true);
    assert.equal(config.getConfig(GuildConfigs.GUIDE_FORUM_ID), FORUM_CHANNEL);
});

test("a Crea feature adds or removes only its name, keeps unknown names, redeploys, and answers privately", async () => {
    const config = store();
    config.setConfig(GuildConfigs.CREA_FEATURES, ["somethingOld"]);
    const { ctx, redeploys } = guild();
    const feature = featureSettingFor("testWithCrea");
    const on = await feature.set("true", config, ctx);
    assert.deepEqual(on, { ok: true, reply: "Test submissions in Crea with the archive's shared testing budget: on. Enabled now: `testWithCrea`.", visibility: "private" });
    assert.deepEqual(config.getConfig(GuildConfigs.CREA_FEATURES), ["somethingOld", "testWithCrea"]);
    assert.equal(feature.currentText(config), "on");
    await feature.set("true", config, ctx);
    assert.deepEqual(config.getConfig(GuildConfigs.CREA_FEATURES), ["somethingOld", "testWithCrea"]);
    const off = await feature.set("false", config, ctx);
    assert.deepEqual(off, { ok: true, reply: "Test submissions in Crea with the archive's shared testing budget: off. Enabled now: none.", visibility: "private" });
    assert.deepEqual(config.getConfig(GuildConfigs.CREA_FEATURES), ["somethingOld"]);
    assert.equal(redeploys(), 3);
    assert.equal(feature, findConfigSetting("testWithCrea"));
    assert.equal(feature.offered, false);
});

test("the settings view lists every setting with its value and default", () => {
    const config = store();
    config.setConfig(GuildConfigs.MIN_ENDORSEMENTS_REQUIRED, 4);
    config.setConfig(GuildConfigs.ENDORSE_ROLE_IDS, [TEXT_CHANNEL]);
    const text = describeSettings(config);
    const shown = SETTINGS.filter(s => !s.shownWhen);
    for (const s of shown) assert.ok(text.includes(`\`${s.name}\``), `${s.name} missing`);
    assert.ok(text.includes("`minendorsements`: 4, default 1"));
    assert.ok(text.includes(`\`endorseroles\`: <@&${TEXT_CHANNEL}>, default none (set with \`/mwa setendorseroles\`)`));
    assert.equal(CONFIG_SETTINGS.filter(s => !s.shownWhen).every(s => text.includes(`\`${s.name}\`: `)), true);
    assert.ok(text.includes("(Crea features with `/mwa setfeature`)"));
});

test("a feature's settings are listed only once the feature is on, so an archive that turned nothing on reads the old list", () => {
    const config = store();
    const before = describeSettings(config);
    for (const name of ["quietBot", "reviewBoard", "reviewboardchannel", "digestchannel", "agentmonthlytokens", "guidemaintainerrole", "guidedigestchannel"]) {
        assert.ok(!before.includes(`\`${name}\``), `${name} listed while off`);
    }
    assert.ok(before.includes("`testWithCrea`"));
    config.setConfig(GuildConfigs.BOT_FEATURES, ["reviewBoard"]);
    const after = describeSettings(config);
    for (const name of ["reviewBoard", "reviewboardchannel", "digestchannel", "agentmonthlytokens"]) assert.ok(after.includes(`\`${name}\``), `${name} missing`);
    assert.ok(!after.includes("`guidedigestchannel`"));
    assert.ok(after.includes("(features with `/mwa setfeature`)"));
});
