import { ChannelType, MessageType, PermissionFlagsBits as P, type GuildMember, type Message } from "discord.js";
import { asksToBeIgnored } from "../guild/ChatText.js";
import { freshStaff } from "./Access.js";
import { RequestError } from "./Actions.js";
import { modelText, type AgentContext } from "./AgentContext.js";
import type { GuildHolder } from "../GuildHolder.js";
import type { Job } from "./Jobs.js";

const snowflake = /^\d{17,20}$/;
const read = P.ViewChannel | P.ReadMessageHistory;
export type HistoryQuery = {
    channel: string | null;
    before: string | null;
    search: string | null;
    earliest: boolean;
};

function excerpt(message: Message, limit: number, phrase?: string) {
    if (
        message.author.bot ||
        message.webhookId ||
        message.system ||
        message.messageSnapshots?.size ||
        ![MessageType.Default, MessageType.Reply].includes(message.type) ||
        /^[!/]/.test(message.content.trim()) ||
        asksToBeIgnored(message.content)
    )
        return;
    const clean = modelText(message.content.replace(/\|\|[\s\S]*?(?:\|\||$)/g, "[spoiler]").replace(/\s+/g, " "));
    const start = phrase ? Math.max(0, clean.toLowerCase().indexOf(phrase) - 160) : 0;
    const text = (start ? "…" : "") + clean.slice(start, start + limit);
    const files = [...message.attachments.values()]
        .filter((file) => !file.spoiler && !file.name.startsWith("SPOILER_"))
        .slice(0, 3)
        .map((file) => modelText(file.name, 60));
    if (!text && !files.length) return;
    return {
        id: message.id,
        by: message.author.id,
        text,
        files: files.length ? files : undefined,
        url: `https://discord.com/channels/${message.guildId}/${message.channelId}/${message.id}`,
    };
}

/** A bounded read-only tool. Search may skip several pages of irrelevant chat without putting them into model context.
 * No attachments are downloaded. Use the oldest examined Discord ID as the next exclusive boundary. */
export async function readHistory(ctx: AgentContext, job: Job, options: HistoryQuery, initial = false) {
    const { holder, actor, channel: here, origin, cutoff } = ctx.input;
    const channelId = options.channel ?? here;
    if (channelId !== here && !ctx.direct.has(channelId) && !ctx.input.prior?.scope.channels.includes(channelId)) {
        throw new RequestError("Please link the channel or message to read.");
    }
    const ceiling = origin?.id ?? cutoff;
    if (!ceiling || !snowflake.test(ceiling)) throw new RequestError("No message boundary is available.");
    const query = {
        ...options,
        channel: channelId,
        before: options.before ?? (options.earliest ? null : (ctx.cursors[channelId] ?? null)),
    };
    const result = await historyPage(
        holder,
        channelId,
        ceiling,
        query,
        async () => {
            job.checkpoint();
            const member = await freshStaff(holder, actor);
            if (member) await ctx.read(channelId);
            return member;
        },
        initial
    );
    job.checkpoint();
    if (result.olderBefore) ctx.cursors[channelId] = result.olderBefore;
    return result;
}

/** Shared with the ordinary chat tool, which is always confined to the current room. */
export async function historyPage(
    holder: GuildHolder,
    channelId: string,
    ceiling: string,
    options: HistoryQuery,
    authorize: () => Promise<GuildMember | null>,
    initial = false
) {
    const term = options.search?.trim().toLowerCase();
    const oldest = options.earliest;
    if (oldest && options.before) throw new RequestError("Choose the beginning or an earlier boundary.");
    let cursor = options.before ?? ceiling;
    if (!snowflake.test(cursor) || BigInt(cursor) > BigInt(ceiling))
        throw new RequestError("Choose a message before this request.");
    const items = [];
    let left = initial ? 2600 : 5200;
    let exhausted = false;
    const limit = initial ? 6 : oldest ? 4 : term ? 100 : 12;
    const pages = term && !oldest ? 6 : 1;
    for (let n = 0; n < pages; n++) {
        const member = await authorize();
        const source = await holder
            .getGuild()
            .channels.fetch(channelId, { force: true })
            .catch(() => null);
        const me = holder.getGuild().members.me;
        if (
            !member ||
            !source ||
            !source.isTextBased() ||
            source.id !== channelId ||
            source.guildId !== holder.getGuildId() ||
            (source.type === ChannelType.PrivateThread &&
                !member.permissions.has(P.ManageThreads) &&
                !source.members.cache.has(member.id)) ||
            !me ||
            !source.permissionsFor(member)?.has(read) ||
            !source.permissionsFor(me)?.has(read)
        ) {
            throw new RequestError("I can’t read older messages in that channel.");
        }
        const found = await source.messages.fetch({ limit, cache: false, ...(oldest ? { after: "0" } : { before: cursor }) });
        const rows = [...found.values()].sort((a, b) => (BigInt(a.id) > BigInt(b.id) ? -1 : 1));
        if (
            rows.some(
                (row) =>
                    !snowflake.test(row.id) ||
                    row.guildId !== holder.getGuildId() ||
                    row.channelId !== channelId ||
                    (!oldest && BigInt(row.id) >= BigInt(cursor))
            )
        )
            throw new RequestError("History did not advance in the selected channel.");
        let full = false;
        for (const row of rows) {
            if (BigInt(row.id) >= BigInt(ceiling)) continue;
            const item = excerpt(row, initial ? 240 : oldest ? 450 : 800, term);
            const matching = item && (!term || [item.text, ...(item.files ?? [])].join(" ").toLowerCase().includes(term));
            if (matching && (items.length >= 12 || JSON.stringify(item).length > left)) {
                full = true;
                break;
            }
            cursor = row.id;
            if (!matching) continue;
            items.push(item);
            left -= JSON.stringify(item).length;
        }
        if (full) break;
        if (oldest || rows.length < limit) {
            exhausted = true;
            break;
        }
    }
    return { channel: channelId, olderBefore: exhausted ? null : cursor, beginning: exhausted, items: items.reverse() };
}
