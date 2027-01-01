import fs from "fs/promises";
import { GuildConfigs } from "../config/GuildConfigs.js";
import type { GuildHolder } from "../GuildHolder.js";
import { getRepositoryKey } from "../utils/GithubUrls.js";
import { safeJoinPath } from "../utils/SafePath.js";

/**
 * Finds another whitelisted guild whose GitHub repository is the given one (a key from getRepositoryKey): each
 * archive must push to its own repository. Guilds the bot has loaded are read from memory; other whitelisted guilds
 * with a config folder (the bot is not in them at the moment) are read from their config.json on disk, read-only.
 * @returns The other guild's id, or null if no other guild uses the repository.
 */
export async function findOtherGuildUsingRepository(guildHolder: GuildHolder, repoKey: string): Promise<string | null> {
    const bot = guildHolder.getBot();
    const ownGuildId = guildHolder.getGuildId();

    for (const [guildId, otherHolder] of bot.guilds.entries()) {
        if (guildId === ownGuildId) continue;
        const otherUrl = otherHolder.getConfigManager().getConfig(GuildConfigs.GITHUB_REPO_URL);
        if (otherUrl && getRepositoryKey(otherUrl) === repoKey) {
            return guildId;
        }
    }

    const configRoot = safeJoinPath(process.cwd(), 'config');
    const entries = await fs.readdir(configRoot, { withFileTypes: true }).catch(() => []);
    const whitelist = bot.getGuildWhitelistManager();
    for (const entry of entries) {
        const guildId = entry.name;
        if (!entry.isDirectory() || !/^\d{17,20}$/.test(guildId)) continue;
        if (guildId === ownGuildId || bot.guilds.has(guildId) || !whitelist.isGuildAllowed(guildId)) continue;
        try {
            const raw = await fs.readFile(safeJoinPath(configRoot, guildId, 'config.json'), 'utf-8');
            const otherUrl = (JSON.parse(raw) as Record<string, unknown>)[GuildConfigs.GITHUB_REPO_URL.id];
            if (typeof otherUrl === 'string' && otherUrl && getRepositoryKey(otherUrl) === repoKey) {
                return guildId;
            }
        } catch {
            // No readable config for this guild: it has no repository to compare.
        }
    }
    return null;
}
