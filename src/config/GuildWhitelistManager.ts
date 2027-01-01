import fs from "fs/promises";
import { Snowflake } from "discord.js";
import { writeFileAtomic } from "../utils/AtomicFile.js";
import { safeWorkspacePath } from "../utils/SafePath.js";

type GuildWhitelistData = {
    guildIds: Snowflake[];
};

/**
 * The guilds the bot serves. An empty list (or no file) means every guild is allowed. A file that exists but cannot
 * be read fails closed: no guild is allowed, the file is never saved over, and changes are refused until it is
 * repaired and the bot restarted.
 */
export class GuildWhitelistManager {
    private guildIds: Set<Snowflake> = new Set();

    /** Why the file could not be read, when it could not. */
    private unreadable: string | null = null;

    constructor(private readonly filePath: string) {
        this.filePath = safeWorkspacePath(filePath);
    }

    public async load(): Promise<void> {
        this.guildIds = new Set();
        this.unreadable = null;
        let raw: string;
        try {
            raw = await fs.readFile(this.filePath, "utf-8");
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
            this.failClosed(`cannot be read: ${(error as Error).message}`);
            return;
        }
        let parsed: unknown;
        try {
            parsed = JSON.parse(raw);
        } catch (error) {
            this.failClosed(`is not valid JSON: ${(error as Error).message}`);
            return;
        }
        const ids: unknown = Array.isArray(parsed) ? parsed
            : typeof parsed === "object" && parsed !== null ? (parsed as Partial<GuildWhitelistData>).guildIds ?? []
            : undefined;
        if (!Array.isArray(ids)) {
            this.failClosed("is neither a list of guild ids nor {guildIds: [...]}");
            return;
        }
        this.guildIds = new Set(ids.filter(id => this.isValidSnowflake(id)));
    }

    private failClosed(reason: string): void {
        this.unreadable = reason;
        console.error(`Guild whitelist ${this.filePath} ${reason}. Failing closed: no guild is served until it is repaired and the bot restarted.`);
    }

    /** Why the whitelist file could not be read, or null. */
    public getUnreadableReason(): string | null {
        return this.unreadable;
    }

    public getGuildIds(): Snowflake[] {
        return Array.from(this.guildIds.values()).sort();
    }

    public isEnforced(): boolean {
        return this.unreadable !== null || this.guildIds.size > 0;
    }

    public isGuildAllowed(guildId: Snowflake): boolean {
        if (this.unreadable !== null) {
            return false;
        }
        if (!this.isEnforced()) {
            return true;
        }
        return this.guildIds.has(guildId);
    }

    public async addGuild(guildId: Snowflake): Promise<boolean> {
        this.refuseIfUnreadable();
        if (this.guildIds.has(guildId)) {
            return false;
        }
        this.guildIds.add(guildId);
        await this.save();
        return true;
    }

    public async removeGuild(guildId: Snowflake): Promise<boolean> {
        this.refuseIfUnreadable();
        if (!this.guildIds.delete(guildId)) {
            return false;
        }
        await this.save();
        return true;
    }

    public async clear(): Promise<boolean> {
        this.refuseIfUnreadable();
        if (this.guildIds.size === 0) {
            return false;
        }
        this.guildIds.clear();
        await this.save();
        return true;
    }

    private async save(): Promise<void> {
        const data: GuildWhitelistData = {
            guildIds: this.getGuildIds(),
        };
        await writeFileAtomic(this.filePath, JSON.stringify(data, null, 2));
    }

    private refuseIfUnreadable(): void {
        if (this.unreadable !== null) {
            throw new Error(`The guild whitelist file ${this.unreadable}; repair it and restart before changing it.`);
        }
    }

    private isValidSnowflake(value: unknown): value is Snowflake {
        return typeof value === "string" && /^\d{17,20}$/.test(value);
    }
}
