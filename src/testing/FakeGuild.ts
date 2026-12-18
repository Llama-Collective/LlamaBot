import { ConfigManager } from "../config/ConfigManager.js";
import { GuildConfigs } from "../config/GuildConfigs.js";
import type { GuildHolder } from "../GuildHolder.js";
import type { BotFeature } from "../features/Features.js";

/**
 * A guild holder for unit tests of the bot's own features: its config and bot state live in memory (never loaded or
 * saved), and only the members those features read are present. Cast to GuildHolder where a module asks for one.
 */
export type FakeGuild = {
    getGuildId(): string;
    getConfigManager(): ConfigManager;
    getBotState(): ConfigManager;
};

export function fakeGuild(features: readonly BotFeature[] = [], id = "100000000000000999"): FakeGuild & GuildHolder {
    const config = new ConfigManager(`fake-guild-${id}-never-written.json`);
    const state = new ConfigManager(`fake-guild-${id}-state-never-written.json`);
    config.setConfig(GuildConfigs.BOT_FEATURES, [...features]);
    const fake: FakeGuild = {
        getGuildId: () => id,
        getConfigManager: () => config,
        getBotState: () => state,
    };
    return fake as FakeGuild & GuildHolder;
}
