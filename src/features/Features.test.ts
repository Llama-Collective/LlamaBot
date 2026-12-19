import assert from "node:assert/strict";
import { test } from "node:test";
import { ConfigManager } from "../config/ConfigManager.js";
import { GuildConfigs } from "../config/GuildConfigs.js";
import { featureSettingFor, type SettingContext } from "../config/Settings.js";
import { allFeatures, dependents, featureOn, missingNeeds } from "./Features.js";
import { isoWeek, utcMonth } from "./BotState.js";

const store = () => new ConfigManager("features-test-never-written.json");
const ctx: SettingContext = { fetchChannel: async () => null, redeployCommands: () => { } };

test("every feature is off by default, Crea's and the bot's", () => {
    const config = store();
    for (const feature of allFeatures()) assert.equal(featureOn(config, feature), false, feature);
});

test("staff conversation submissions work independently of chat, panel and agent features", async () => {
    const config = store();
    const setting = featureSettingFor("conversationSubmissions");
    assert.deepEqual(missingNeeds(config, "conversationSubmissions"), []);
    assert.equal((await setting.set("true", config, ctx)).ok, true);
    assert.deepEqual(config.getConfig(GuildConfigs.BOT_FEATURES), ["conversationSubmissions"]);
    assert.equal((await setting.set("false", config, ctx)).ok, true);
    assert.equal(featureOn(config, "conversationSubmissions"), false);
});

test("a bot feature is stored in botFeatures, keeping names the bot does not know", async () => {
    const config = store();
    config.setConfig(GuildConfigs.BOT_FEATURES, ["fromTheFuture"]);
    const quiet = featureSettingFor("quietBot");
    const on = await quiet.set("true", config, ctx);
    assert.equal(on.ok, true);
    assert.deepEqual(config.getConfig(GuildConfigs.BOT_FEATURES), ["fromTheFuture", "quietBot"]);
    assert.deepEqual(config.getConfig(GuildConfigs.CREA_FEATURES), []);
    assert.equal(featureOn(config, "quietBot"), true);
    assert.equal(quiet.currentText(config), "on");
});

test("a feature cannot be turned on before what it needs, nor what it needs turned off under it", async () => {
    const config = store();
    assert.deepEqual(missingNeeds(config, "fileCandidates"), ["panel"]);
    const refused = await featureSettingFor("fileCandidates").set("true", config, ctx);
    assert.deepEqual(refused, { ok: false, problem: "Turn on `panel` first: `fileCandidates` needs it." });
    assert.deepEqual(config.getConfig(GuildConfigs.BOT_FEATURES), []);
    assert.equal((await featureSettingFor("panel").set("true", config, ctx)).ok, true);
    assert.equal((await featureSettingFor("fileCandidates").set("true", config, ctx)).ok, true);
    assert.deepEqual(dependents(config, "panel"), ["fileCandidates"]);
    const stays = await featureSettingFor("panel").set("false", config, ctx);
    assert.deepEqual(stays, { ok: false, problem: "Turn off `fileCandidates` first: it needs `panel`." });
    assert.equal(featureOn(config, "panel"), true);
});

test("weeks are ISO weeks and months are UTC months", () => {
    assert.equal(isoWeek(Date.UTC(2026, 11, 18)), "2026-W51");
    assert.equal(isoWeek(Date.UTC(2027, 0, 1)), "2026-W53");
    assert.equal(isoWeek(Date.UTC(2021, 0, 4)), "2021-W01");
    assert.equal(isoWeek(Date.UTC(2020, 11, 31)), "2020-W53");
    assert.equal(utcMonth(Date.UTC(2026, 11, 31, 23, 59)), "2026-12");
});
