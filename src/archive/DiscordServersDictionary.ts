import { Snowflake } from "discord.js"
import fs from "fs/promises";
import { RepositoryManager } from "./RepositoryManager.js";
import { ReferenceType } from "../utils/ReferenceUtils.js";
import { ArchiveEntry } from "./ArchiveEntry.js";
import { ArchiveEntryReference } from "./ArchiveChannel.js";
import { ArchiveChannelReference } from "./RepositoryConfigs.js";
import { managedDirectory, safeJoinPath, safeWorkspacePath } from "../utils/SafePath.js";
import { writeFileAtomic } from "../utils/AtomicFile.js";
import { errorMessage } from "./GitUtils.js";

export type DiscordServerEntry = {
    id: Snowflake,
    name: string,
    joinURL: string
}

export class DiscordServersDictionary {
    private cache: Promise<DiscordServerEntry[]> | null = null;
    private cacheTimeout?: NodeJS.Timeout;

    constructor(
        private folderPath: string,
        private repositoryManager?: RepositoryManager,
        private fallbackDictionary?: DiscordServersDictionary
    ) {
        this.folderPath = safeWorkspacePath(folderPath);
    }

    getConfigPath(): string {
        return safeJoinPath(this.folderPath, `discords.json`);
    }

    async getCachedServers(): Promise<DiscordServerEntry[]> {
        clearTimeout(this.cacheTimeout);
        this.cacheTimeout = setTimeout(() => {
            this.cache = null;
        }, 5 * 60 * 1000);

        if (this.cache) {
            return this.cache;
        }
        this.cache = this.getServers();

        return this.cache;
    }

    async getCachedServersWithFallback(): Promise<DiscordServerEntry[]> {
        const servers = await this.getCachedServers();
        if (!this.fallbackDictionary) {
            return servers;
        }

        const combined = [...servers];
        const ids = new Set(servers.map(s => s.id));
        const fallbackServers = await this.fallbackDictionary.getCachedServersWithFallback();
        for (const server of fallbackServers) {
            if (!ids.has(server.id)) {
                combined.push(server);
            }
        }

        return combined;
    }

    async getServers(): Promise<DiscordServerEntry[]> {
        await managedDirectory(this.folderPath);
        const entryPath = this.getConfigPath();
        return JSON.parse(await fs.readFile(entryPath, 'utf-8').catch(() => '[]')) as DiscordServerEntry[];
    }

    async getByID(id: Snowflake): Promise<DiscordServerEntry | undefined> {
        const servers = await this.getCachedServers();
        const entry = servers.find(s => s.id === id);
        if (entry) {
            return entry;
        }
        return this.fallbackDictionary?.getByID(id);
    }

    /**
     * Rewrites the server names and invite links in references of archive entries and definitions. Requires the
     * repository lock; the enclosing transaction commits.
     */
    async updateReferences() {
        if (!this.repositoryManager) {
            return;
        }
        this.repositoryManager.assertLockHeld('DiscordServersDictionary.updateReferences');
        const servers = await this.getCachedServersWithFallback();
        const idToServer = new Map<Snowflake, DiscordServerEntry>();
        for (const server of servers) {
            if (server.id === this.repositoryManager.getGuildHolder().getGuild().id) {
                // Skip own server
                continue;
            }
            idToServer.set(server.id, server);
        }

        let numberOfArchiveUpdates = 0;
        let numberOfDictionaryUpdates = 0;

        await this.repositoryManager.iterateAllEntries(async (entry: ArchiveEntry, _entryRef: ArchiveEntryReference, channelRef: ArchiveChannelReference) => {
            const data = entry.getData();
            let modified = false;
            for (const reference of data.references) {
                if (reference.type === ReferenceType.DISCORD_LINK) {
                    const server = idToServer.get(reference.server);
                    if (server && (reference.serverName !== server.name || reference.serverJoinURL !== server.joinURL)) {
                        reference.serverName = server.name;
                        reference.serverJoinURL = server.joinURL;
                        modified = true;
                    }
                }
            }

            if (modified) {
                if (!this.repositoryManager) {
                    return;
                }
                await this.repositoryManager.addOrUpdateEntryFromData(
                    data,
                    channelRef.id,
                    {},
                    async () => { }
                ).catch((e) => {
                    console.error(`Error updating Discord server references for entry ${data.name} in channel ${channelRef.name}:`, e.message);
                });
                numberOfArchiveUpdates++;
            }

        }).catch((e) => {
            console.error("Error during Discord server tag checking:", e);
        });

        const dictionaryManager = this.repositoryManager.getDictionaryManager();
        await dictionaryManager.iterateEntries(async (definition) => {
            let modified = false;
            for (const reference of definition.references) {
                if (reference.type === ReferenceType.DISCORD_LINK) {
                    const server = idToServer.get(reference.server);
                    if (server && (reference.serverName !== server.name || reference.serverJoinURL !== server.joinURL)) {
                        reference.serverName = server.name;
                        reference.serverJoinURL = server.joinURL;
                        modified = true;
                    }
                }
            }

            if (modified) {
                await dictionaryManager.saveEntry(definition).catch((e) => {
                    console.error(`Error updating Discord server references for definition ${definition.terms[0]}:`, e.message);
                });
                await dictionaryManager.updateStatusMessage(definition).catch((e) => {
                    console.error(`Error updating status message for definition ${definition.terms[0]}:`, e.message);
                });
                numberOfDictionaryUpdates++;
            }
        }).catch((e) => {
            console.error("Error during Discord server tag checking in definitions:", e);
        });
    }

    /**
     * Adds or edits a server. For a repository's dictionary the read-modify-write, the reference updates (for a new
     * server) and the commit run in one repository transaction.
     */
    async addOrEditServer(id: Snowflake, name: string, joinURL: string) {
        const repositoryManager = this.repositoryManager;
        if (!repositoryManager) {
            await this.writeServer(id, name, joinURL);
            return;
        }

        await repositoryManager.withRepoLock(async () => {
            const existed = await this.writeServer(id, name, joinURL);
            await repositoryManager.add(this.getConfigPath()).catch((e) => {
                console.error("Error adding Discord servers dictionary to repository:", e);
            });
            if (!existed) {
                await this.updateReferences().catch((e) => {
                    console.error("Error updating Discord server references after adding new server:", e);
                });
            }
            await repositoryManager.commitAndPush(`${existed ? 'Updated' : 'Added'} Discord server ${name}`).catch((e) => {
                console.error("Error committing Discord servers dictionary:", errorMessage(e));
            });
        });
    }

    /** Writes the server into discords.json; returns whether it was there already. */
    private async writeServer(id: Snowflake, name: string, joinURL: string): Promise<boolean> {
        const servers = await this.getCachedServers();
        const existing = servers.find(s => s.id === id);
        if (existing) {
            existing.name = name;
            existing.joinURL = joinURL;
        } else {
            servers.push({
                id,
                name,
                joinURL
            });
        }
        await writeFileAtomic(this.getConfigPath(), JSON.stringify(servers, null, 2));
        return !!existing;
    }

    /** Removes a server; for a repository's dictionary in one transaction with the reference updates and the commit. */
    async removeServer(id: Snowflake): Promise<boolean> {
        const repositoryManager = this.repositoryManager;
        if (!repositoryManager) {
            return (await this.deleteServer(id)) !== null;
        }

        return repositoryManager.withRepoLock(async () => {
            const removed = await this.deleteServer(id);
            if (!removed) {
                return false;
            }
            await repositoryManager.add(this.getConfigPath()).catch((e) => {
                console.error("Error adding Discord servers dictionary to repository:", e);
            });
            await this.updateReferences().catch((e) => {
                console.error("Error updating Discord server references after removing server:", e);
            });
            await repositoryManager.commitAndPush(`Removed Discord server ${removed.name}`).catch((e) => {
                console.error("Error committing Discord servers dictionary:", errorMessage(e));
            });
            return true;
        });
    }

    /** Removes the server from discords.json; returns it, or null if it was not there. */
    private async deleteServer(id: Snowflake): Promise<DiscordServerEntry | null> {
        const servers = await this.getCachedServers();
        const index = servers.findIndex(s => s.id === id);
        if (index === -1) {
            return null;
        }
        const [removed] = servers.splice(index, 1);
        await writeFileAtomic(this.getConfigPath(), JSON.stringify(servers, null, 2));
        return removed;
    }

}
