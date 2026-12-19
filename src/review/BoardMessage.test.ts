import "../testing/nativeStubs.js";
import assert from "node:assert/strict";
import test from "node:test";
import { ChannelType, RESTJSONErrorCodes } from "discord.js";
import { ConfigManager } from "../config/ConfigManager.js";
import { GuildConfigs } from "../config/GuildConfigs.js";
import type { GuildHolder } from "../GuildHolder.js";

const { refreshBoard, refreshBoardIfDue } = await import("./BoardMessage.js");

function fixture() {
    const config = new ConfigManager("unused.json");
    config.setConfig(GuildConfigs.BOT_FEATURES, ["reviewBoard"]);
    config.setConfig(GuildConfigs.REVIEW_BOARD_CHANNEL_ID, "staff");
    const writes: string[] = [];
    config.saveConfig = async () => { writes.push("saved"); };
    const channel = {
        type: ChannelType.GuildText,
        messages: {
            edit: async (id: string) => { writes.push("edit " + id); },
        },
        send: async () => {
            writes.push("send");
            await new Promise(resolve => setImmediate(resolve));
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
    channel.messages.edit = async () => { throw new Error("temporary failure"); };
    await assert.rejects(refreshBoard(holder, "staff"), /temporary failure/);
    assert.equal(config.getConfig(GuildConfigs.REVIEW_BOARD_MESSAGE_ID), "previous");
    channel.messages.edit = async () => { throw { code: RESTJSONErrorCodes.UnknownMessage }; };
    await refreshBoard(holder, "staff");
    await refreshBoard(holder, "old-channel");
    config.setConfig(GuildConfigs.BOT_FEATURES, []);
    await refreshBoard(holder, "staff");
    assert.deepEqual(writes, ["send", "saved"]);
});
