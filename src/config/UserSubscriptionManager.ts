import { Snowflake } from "discord.js";
import fs from "fs/promises";
import { safeWorkspacePath } from "../utils/SafePath.js";
import { writeFileAtomic } from "../utils/AtomicFile.js";
import { WorkQueue } from "../utils/WorkQueue.js";
export type UserSubscriptions = Record<Snowflake, Snowflake[]>;

export class UserSubscriptionManager {
    private readonly changes = new WorkQueue();
    constructor(private filePath: string) {
        this.filePath = safeWorkspacePath(filePath);
    }

    async getSubscriptions(): Promise<UserSubscriptions> {
        try {
            const data = await fs.readFile(this.filePath, "utf-8");
            const parsed = JSON.parse(data);
            if (
                parsed === null ||
                typeof parsed !== "object" ||
                Array.isArray(parsed) ||
                !Object.values(parsed).every((ids) => Array.isArray(ids) && ids.every((id) => typeof id === "string"))
            ) {
                throw new Error("Unreadable subscription list.");
            }
            return parsed as UserSubscriptions;
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
            throw error;
        }
    }

    async saveSubscriptions(subscriptions: UserSubscriptions): Promise<void> {
        await writeFileAtomic(this.filePath, JSON.stringify(subscriptions, null, 2));
    }

    async getSubscribersForChannel(channelId: Snowflake): Promise<Snowflake[]> {
        try {
            return (await this.getSubscriptions())[channelId] ?? [];
        } catch {
            console.warn("Skipping subscriber mentions because the subscription list could not be read.");
            return [];
        }
    }

    async subscribeUserTo(userId: Snowflake, channelIds: Snowflake[]): Promise<number> {
        return this.update(userId, channelIds, true);
    }

    async unsubscribeUserFrom(userId: Snowflake, channelIds: Snowflake[]): Promise<number> {
        return this.update(userId, channelIds, false);
    }

    async unsubscribeUserFromAll(userId: Snowflake): Promise<number> {
        return this.update(userId, null, false);
    }

    async channelsFor(userId: Snowflake): Promise<string[]> {
        const subs = await this.getSubscriptions();
        return Object.keys(subs)
            .filter((id) => subs[id].includes(userId))
            .sort();
    }

    /** All callers share one read/modify/write queue. Revalidate the preview inside that queue. */
    async update(userId: Snowflake, channelIds: Snowflake[] | null, enabled: boolean, expected?: readonly string[]) {
        return this.changes.run(async () => {
            const subs = await this.getSubscriptions();
            const ids = channelIds ?? Object.keys(subs);
            if (expected) {
                const current = ids.filter((id) => subs[id]?.includes(userId)).sort();
                if (JSON.stringify(current) !== JSON.stringify(expected)) throw new Error("Subscriptions changed.");
            }
            let count = 0;
            for (const id of new Set(ids)) {
                const members = subs[id] ?? [];
                if (members.includes(userId) === enabled) continue;
                const next = enabled ? [...members, userId] : members.filter((member) => member !== userId);
                if (next.length) subs[id] = next;
                else delete subs[id];
                count++;
            }
            if (count) await this.saveSubscriptions(subs);
            return count;
        });
    }
}
