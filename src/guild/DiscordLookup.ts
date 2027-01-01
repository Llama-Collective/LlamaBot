import type { RESTJSONErrorCodes } from "discord.js";

/** Only a confirmed deletion authorizes a replacement. A network or API failure must leave the post alone. */
export async function existingDiscordItem<T>(lookup: Promise<T | null>, missing: RESTJSONErrorCodes): Promise<T | null> {
    try {
        const item = await lookup;
        if (!item) throw new Error("Discord could not confirm whether the previous post still exists.");
        return item;
    } catch (error) {
        if ((error as { code?: number } | null)?.code === missing) return null;
        throw error;
    }
}
