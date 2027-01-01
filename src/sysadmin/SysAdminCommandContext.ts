import { Client, Guild } from "discord.js";
import { GuildHolder } from "../GuildHolder.js";
import { GuildWhitelistManager } from "../config/GuildWhitelistManager.js";

export type SysAdminCommandContext = {
    client: Client;
    guilds: Map<string, GuildHolder>;
    dayTaskTimestamps: Map<string, number>;
    guildWhitelistManager: GuildWhitelistManager;
    /** Starts serving a joined guild that is whitelisted (no-op if already served). */
    setupGuild: (guild: Guild) => Promise<void>;
    /** Stops serving a guild, writing its pending state to disk first. */
    removeGuild: (guildId: string) => Promise<void>;
};
