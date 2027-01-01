import type { GuildTextBasedChannel, Message } from "discord.js";

/** Newest first, including both endpoints. A fresh cursor and no cache keep long reads bounded. */
export async function* historyPages(
    channel: GuildTextBasedChannel, before: string, first?: string,
): AsyncGenerator<Message<true>[]> {
    let upper = BigInt(before);
    const lower = BigInt(first ?? "0");
    while (upper > lower) {
        const page = await channel.messages.fetch({ limit: 100, before: String(upper), cache: false });
        if (!page.size) break;
        const rows = [...page.values()].sort((a, b) => BigInt(a.id) > BigInt(b.id) ? -1 : 1);
        if (rows.some(m => m.channelId !== channel.id || m.guildId !== channel.guildId || BigInt(m.id) >= upper)) {
            throw new Error("History did not advance in the requested channel.");
        }
        upper = BigInt(rows.at(-1)!.id);
        yield rows.filter(m => BigInt(m.id) >= lower);
        if (page.size < 100) break;
    }
}
