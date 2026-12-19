import { ChannelType, type ForumChannel, type GuildTextBasedChannel, type Message } from "discord.js";
import type { GuildHolder } from "../GuildHolder.js";
import type { Job } from "../staff/Jobs.js";
import { historyPages } from "../utils/HistoryPages.js";
import { destinationFor } from "./ConversationAccess.js";
import { eligibleSnapshot } from "./ConversationHistory.js";
import { ConversationError, safeText, safeTitle, type Range, type SourceMessage } from "./ConversationRules.js";
import { fingerprint, reference, type ProposedPost, type Reference, type Scanned } from "./ImportPlan.js";

export type ImportRange = Range & { source: string; includeRelays?: boolean };
export type CommandStamp = { id: string; by: string; content: string };

/** The initiating message and a later explicit confirmation must both still exist unaltered. */
export async function unchanged(message: Message<true>, stamp: CommandStamp) {
    const live = await message.channel.messages.fetch({ message: stamp.id, force: true, cache: false }).catch(() => null);
    if (!live || live.author.id !== stamp.by || live.content !== stamp.content || live.webhookId || live.author.bot) {
        throw new ConversationError("A request was changed or removed. Start a fresh import.");
    }
}

export async function importAccess(holder: GuildHolder, message: Message<true>, channel: string) {
    const source = await holder.getGuild().channels.fetch(channel, { force: true }).catch(() => null);
    if (!source || source.id !== channel || source.guildId !== holder.getGuildId() ||
        (!source.isTextBased() && source.type !== ChannelType.GuildForum)) {
        throw new ConversationError("Choose a readable channel or forum in this server.");
    }
    const destination = await destinationFor(holder, message, source);
    return { source, destination };
}

/** Discord pages public archived threads by archive time. A stalled cursor must never produce a partial preview. */
export async function publicPosts(forum: ForumChannel, cutoff: string, job: Job, recheck: () => Promise<void>) {
    const threads = new Map<string, { id: string; name: string }>();
    const add = (thread: {id: string; guildId: string; parentId: string | null; type: number; name: string}) => {
        if (thread.parentId === forum.id && thread.guildId === forum.guildId && thread.type === ChannelType.PublicThread &&
            BigInt(thread.id) < BigInt(cutoff)) threads.set(thread.id, { id: thread.id, name: safeTitle(thread.name) });
    };
    const active = await forum.threads.fetchActive(false);
    for (const thread of active.threads.values()) add(thread);
    let before: number | undefined;
    while (true) {
        job.progress("Finding forum posts", threads.size);
        await recheck();
        job.checkpoint();
        const page = await forum.threads.fetchArchived({ type: "public", limit: 100, before }, false);
        for (const thread of page.threads.values()) add(thread);
        if (!page.hasMore) break;
        const oldest = Math.min(...[...page.threads.values()].map(thread => thread.archiveTimestamp ?? Infinity));
        if (!Number.isFinite(oldest) || before !== undefined && oldest >= before) {
            throw new ConversationError("The forum stopped returning earlier pages. Please retry the scan.");
        }
        before = oldest;
    }
    return [...threads.values()].sort((a, b) => BigInt(a.id) < BigInt(b.id) ? -1 : 1);
}

function snapshot(message: Message, command: Message<true>, range: ImportRange) {
    return eligibleSnapshot(message, command.client.user.id, command.guild.members.me?.roles.botRole?.id, range.includeRelays);
}

function label(message: Message, row: SourceMessage): string {
    // Read the heading before safeText flattens newlines. Ignore hidden material even across lines.
    const first = message.content.replace(/\|\|[\s\S]*?(?:\|\||$)/g, "").trim().split(/\r?\n/, 1)[0];
    return safeText(first || (row.relayed && message.embeds?.[0]?.title ? "Title: " + message.embeds[0].title : ""));
}

export async function scanHistory(
    holder: GuildHolder, command: Message<true>, cutoff: string, range: ImportRange, job: Job,
    report: (count: number) => Promise<void>,
): Promise<Scanned[]> {
    const { source } = await importAccess(holder, command, range.source);
    const forum = source.type === ChannelType.GuildForum;
    if (forum && (range.count || range.start || range.end)) {
        throw new ConversationError("Choose an entire forum, or use message links within a single post.");
    }
    const recheck = async () => { await importAccess(holder, command, range.source); };
    const list = forum ? await publicPosts(source, cutoff, job, recheck) :
        [{ id: source.id, name: source.isThread() ? safeTitle(source.name) : undefined }];
    const groups: Scanned[] = [];
    const before = range.end ? String(BigInt(range.end) + 1n) : cutoff;
    let count = 0;
    for (const [index, topic] of list.entries()) {
        job.checkpoint();
        const channel = forum ? (await importAccess(holder, command, topic.id)).source : source;
        if (channel.type === ChannelType.GuildForum || forum && (!channel.isThread() || channel.parentId !== source.id)) {
            throw new ConversationError("The source channel changed during the scan. Start again.");
        }
        const rows: Reference[] = [];
        let pageNumber = 0;
        for await (const page of historyPages(channel, before, range.start)) {
            job.checkpoint();
            if (pageNumber++ > 0) await recheck();
            for (const message of page) {
                const row = snapshot(message, command, range);
                if (!row) continue;
                rows.push(reference(channel.id, row, label(message, row)));
                if (range.count && rows.length === range.count) break;
            }
            job.progress(forum ? `Reading forum post ${index + 1} of ${list.length}` : "Reading messages", count + rows.length);
            await report(count + rows.length);
            if (range.count && rows.length === range.count) break;
        }
        rows.reverse();
        if (range.start && range.start !== rows[0]?.id || range.end && range.end !== rows.at(-1)?.id) {
            throw new ConversationError("I couldn’t read both ends of the selection. Check the links and who posted them.");
        }
        if (range.count && rows.length < range.count) throw new ConversationError(`I found ${rows.length} eligible messages. Choose a smaller count or ask for the whole channel.`);
        if (rows.length) groups.push({ channel: topic.id, name: topic.name, rows });
        count += rows.length;
    }
    await recheck();
    return groups;
}

/** Re-read only the proposed messages. Compare content, author and files, ignoring refreshed CDN signatures. */
export async function readGroup(
    channel: GuildTextBasedChannel, command: Message<true>, range: ImportRange, group: ProposedPost, job: Job,
): Promise<SourceMessage[]> {
    const refs = new Map(group.rows.map(ref => [ref.id, ref]));
    const found = new Map<string, SourceMessage>();
    const changed = () => new ConversationError("A source changed or disappeared. Rescan before importing that group.");
    if (!refs.size || group.rows.some(row => row.channel !== channel.id)) throw changed();
    const add = (message: Message) => {
        const ref = refs.get(message.id);
        if (!ref) return;
        const row = snapshot(message, command, range);
        if (message.guildId !== command.guildId || message.channelId !== channel.id || !row || fingerprint(row) !== ref.digest) throw changed();
        found.set(row.id, row);
    };
    if (refs.size === 1) {
        const single = await channel.messages.fetch({ message: group.rows[0].id, cache: false, force: true }).catch(() => null);
        if (!single) throw changed();
        add(single);
    } else {
        for await (const page of historyPages(channel, String(BigInt(group.rows.at(-1)!.id) + 1n), group.rows[0].id)) {
            job.checkpoint();
            for (const message of page) add(message);
            if (found.size === refs.size) break;
        }
    }
    job.checkpoint();
    if (found.size !== refs.size) throw changed();
    return group.rows.map(r => found.get(r.id)!);
}
