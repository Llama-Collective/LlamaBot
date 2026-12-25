import type { MoveTicket } from "./VerifiedMove.js";
import { Snowflake } from "discord.js"
import { Bot } from "../Bot.js";

export type MoveConvoData = {
    userId: Snowflake;
    channelId: Snowflake;
    startMessageId?: Snowflake;
    endMessageId?: Snowflake;
    ticket?: MoveTicket;
}

export function getOrMakeMoveConvoData(bot: Bot, userId: Snowflake, channelId: Snowflake): MoveConvoData {
    let data = getMoveConvoData(bot, userId, channelId);
    if (!data) {
        data = {
            userId,
            channelId,
        };
        saveMoveConvoData(bot, data);
    }
    delete data.ticket; // changing a marker invalidates any pending confirmation
    return data;
}

export function getMoveConvoData(bot: Bot, userId: Snowflake, channelId: Snowflake): MoveConvoData | undefined {
    const tempDataStore = bot.getTempDataStore();
    const key = `move-convo-${userId}-${channelId}`;
    let data = tempDataStore.getEntry(key);
    if (data && data.expiresAt > Date.now()) {
        return data.data as MoveConvoData;
    };
    return undefined;
}


export function saveMoveConvoData(bot: Bot, data: MoveConvoData): void {
    const tempDataStore = bot.getTempDataStore();
    const key = `move-convo-${data.userId}-${data.channelId}`;
    tempDataStore.addEntry(key, data, 15 * 60 * 1000); // 15 minutes
}

export function removeMoveConvoData(bot: Bot, userId: Snowflake, channelId: Snowflake): void {
    const tempDataStore = bot.getTempDataStore();
    const key = `move-convo-${userId}-${channelId}`;
    tempDataStore.removeEntry(key);
}
