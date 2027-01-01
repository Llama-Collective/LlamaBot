import { editMessage } from "../ui/Outbound.js";
import fs from "node:fs/promises";
import path from "node:path";
import { MessageFlags, TextDisplayBuilder, type Message } from "discord.js";
import type { GuildHolder } from "../GuildHolder.js";
import { managedDirectory } from "../utils/SafePath.js";
import { writeFileAtomic } from "../utils/AtomicFile.js";

/** Shared by every staff account, including administrators, across channels and restarts. */
export const MESSAGE_LIMIT = 30;
export const MESSAGE_WINDOW = 10 * 60_000;
export const RETRACTION_LIMIT = 3;
export const RETRACTION_WINDOW = 5 * 60_000;
export const RETRACTION_RULE = `This server allows up to ${RETRACTION_LIMIT} archive retractions every ${RETRACTION_WINDOW / 60_000} minutes.`;
export class RemovalDenied extends Error {}

/**
 * A single, durable allowance per guild and kind. No per-actor keys, flags, overrides or queued retries.
 * The exclusive file spans the action as well as the reservation. An interrupted operation with unknown
 * outcome stays blocked until an operator has inspected the stale lock. Chat commands cannot reset it.
 */
async function reserve<T>(holder: GuildHolder, kind: "messages" | "retraction", count: number, work: () => Promise<T>): Promise<T> {
    const cap = kind === "messages" ? MESSAGE_LIMIT : RETRACTION_LIMIT;
    const windowMs = kind === "messages" ? MESSAGE_WINDOW : RETRACTION_WINDOW;
    const rule = kind === "messages"
        ? `Staff can delete up to ${cap} messages every ${windowMs / 60_000} minutes across this server.`
        : RETRACTION_RULE;
    if (!Number.isSafeInteger(count) || count < 1 || count > cap) throw new RemovalDenied(rule);
    const file = path.join(holder.getGuildFolder(), `removal-${kind}.json`);
    const lock = file + ".lock";
    const handle = await managedDirectory(holder.getGuildFolder(), false).then(() => fs.open(lock, "wx", 0o600)).catch(error => {
        if (error.code === "EEXIST") throw new RemovalDenied(`Another removal is active or was interrupted. ${rule}`);
        console.error("Cannot reserve removal allowance:", error);
        throw new RemovalDenied("Cannot check the server’s removal limit. Nothing was removed.");
    });
    let release = true;
    try {
        let previous: number[];
        try {
            await handle.writeFile(JSON.stringify({ pid: process.pid, started: Date.now() }));
            const text = await fs.readFile(file, "utf8").catch(error => {
                if (error.code === "ENOENT") return "[]";
                throw error;
            });
            const ledger: unknown = JSON.parse(text);
            if (!Array.isArray(ledger) || ledger.length > cap || !ledger.every(at => Number.isSafeInteger(at) && at > 0)) {
                throw new Error("Invalid removal ledger");
            }
            const now = Date.now();
            previous = ledger.filter(at => now - at < windowMs);
            if (previous.length + count > cap) throw new RemovalDenied(rule + " Try again later.");
            // A failed or ambiguous API call consumes its reservation too.
            await writeFileAtomic(file, JSON.stringify([...previous, ...Array(count).fill(now)]));
        } catch (error) {
            if (error instanceof RemovalDenied) throw error;
            console.error("Cannot persist removal allowance:", error);
            throw new RemovalDenied("Cannot check the server’s removal limit. Nothing was removed.");
        }
        try {
            return await work();
        } finally {
            // Even a slow transaction leaves a full window after the last change.
            try {
                await writeFileAtomic(file, JSON.stringify([...previous, ...Array(count).fill(Date.now())]));
            } catch (error) {
                // The first reservation may already have expired. Keep the lock for operator
                // inspection and preserve the actual result of the Discord or Git operation.
                release = false;
                console.error("Removal completion time could not be stored. Keeping the removal lock:", lock, error);
            }
        }
    } finally {
        await handle.close();
        if (release) await fs.unlink(lock);
    }
}

export function guardedRetraction<T>(holder: GuildHolder, work: () => Promise<T>): Promise<T> {
    return reserve(holder, "retraction", 1, work);
}

/** Every staff-selected deletion, including a selection of bot messages, spends the same allowance. */
export async function removeMessages(holder: GuildHolder, messages: readonly Message[]): Promise<number> {
    if (!messages.length) return 0;
    if (messages.some(message => message.guildId !== holder.getGuildId() || message.id === message.channelId || message.hasThread)) {
        throw new RemovalDenied("Keep channel starters and messages with discussion threads. No messages were removed.");
    }
    return reserve(holder, "messages", messages.length, async () => {
        let removed = 0;
        for (const message of messages) {
            try { await message.delete(); removed++; }
            catch { break; } // stop on missing access, ambiguous response or a disappearing message
        }
        return removed;
    });
}

/** Automatic cleanup of our own tracked output only. Never take message IDs from a staff request here. */
export async function retireOutput(holder: GuildHolder, message: Message, text: string): Promise<void> {
    const botId = holder.getBot().client.user?.id;
    if (!botId || message.guildId !== holder.getGuildId() || message.author.id !== botId ||
        message.webhookId || message.id === message.channelId || message.hasThread || message.pinned) return;
    try {
        await message.delete();
        return;
    } catch (error) {
        if ((error as { code?: number })?.code === 10008) return; // already gone
    }
    const replacement = message.flags?.has(MessageFlags.IsComponentsV2)
        ? { flags: MessageFlags.IsComponentsV2 as const, components: [new TextDisplayBuilder().setContent(text)] }
        : { content: text, embeds: [], components: [] };
    await editMessage(message, { ...replacement, attachments: [], allowedMentions: { parse: [] } });
}
