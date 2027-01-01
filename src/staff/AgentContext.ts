import type { GuildMember, Message } from "discord.js";
import { isFeatureOn } from "../features/Features.js";
import type { GuildHolder } from "../GuildHolder.js";
import { writtenMention } from "../guild/ChatStart.js";
import { asksToBeIgnored, modelText } from "../guild/ChatText.js";
import { preferenceMember } from "../preferences/Preferences.js";
import { canRead, freshStaff, admin, mayShare } from "./Access.js";
import { RequestError, type Task } from "./Actions.js";
import { checkTask } from "./Operations.js";
import { messageLinks } from "./Requests.js";
import type { UpdateSource } from "./DraftUpdate.js";
import { resolveTarget } from "./Target.js";

export const RESTRICTED = "That source has a different audience. Ask there or use /llama ask.";
export async function checkAudience(holder: GuildHolder, where: string, scope: Scope) {
    if (scope.admin) throw new RequestError("Use /llama ask for administrator-only details.");
    for (const source of new Set([...scope.channels, ...scope.submissions])) {
        if (!(await mayShare(holder, source, where))) throw new RequestError(RESTRICTED);
    }
}

export const STAFF_TTL = 10 * 60_000;
export type Surface = "mention" | "private" | "my-mention" | "my-private";
export type Scope = {
    channels: string[];
    submissions: string[];
    checks: Task[];
    admin: boolean;
};
export type Memory = {
    prompt?: string;
    /** IDs in the last question that the requester supplied or the bot actually read. */
    clarification?: { sources: string[] };
    update?: { target: string; source: UpdateSource };
    expires: number;
    scope: Scope;
    turns: { request: string; answer: string }[];
    jobs: string[];
    targets: string[];
    linked: string[];
    cursors: Record<string, string>;
};
export type StaffInput = {
    holder: GuildHolder;
    actor: string;
    channel: string;
    body: string;
    cutoff?: string;
    origin?: Message<true>;
    /** Slash requests have no originating message. */
    parent?: string | null;
    prior?: Memory;
    /** A member requesting their settings never receives staff tools, job data or channel history. */
    personalOnly?: boolean;
};
const historyKey = (holder: GuildHolder, actor: string, channel: string, surface: Surface) =>
    `llama-turn:${holder.getGuildId()}:${actor}:${channel}:${surface}`;

export function recall(holder: GuildHolder, actor: string, channel: string, surface: Surface): Memory | undefined {
    const store = holder.getBot().getTempDataStore?.();
    const item = store?.getEntry(historyKey(holder, actor, channel, surface))?.data as Memory | undefined;
    return item && item.expires > Date.now() ? item : undefined;
}

/** Keep just the request and answer for a few turns. Never persist transcripts or raw tool results. */
export function remember(input: StaffInput, memory: Memory) {
    const { holder, actor, channel, origin } = input;
    const store = holder.getBot().getTempDataStore?.();
    const key = historyKey(
        holder,
        actor,
        channel,
        input.personalOnly ? (origin ? "my-mention" : "my-private") : origin ? "mention" : "private"
    );
    const remaining = memory.expires - Date.now();
    if (remaining > 0 && memory.scope.channels.length <= 32) store?.addEntry(key, memory, remaining);
    else store?.removeEntry(key);
}

/** A reply can identify the subject of an explicit mention. It cannot start a turn on its own. */
export function agentQuestion(message: Message<true>): string | null {
    const content = message.content.trim();
    if (
        message.author.bot ||
        message.webhookId ||
        message.system ||
        message.messageSnapshots?.size ||
        asksToBeIgnored(content) ||
        /^[!/]/.test(content)
    )
        return null;
    const hit = writtenMention(content, message.client.user.id, message.guild.members.me?.roles.botRole?.id);
    if (!hit) return null;
    const { tag: mention, at } = hit;
    return (content.slice(0, at) + " " + content.slice(at + mention.length))
        .trim()
        .replace(/^[\s,!—:-]+/, "")
        .trim();
}

export function explicitChannels(body: string, guild: string) {
    const ids = new Set<string>();
    for (const match of body.matchAll(
        /https?:\/\/(?:(?:www|canary|ptb)\.)?discord(?:app)?\.com\/channels\/(\d{17,20})\/(\d{17,20})/gi
    )) {
        if (match[1] !== guild) throw new RequestError("Please choose a source in this server.");
        ids.add(match[2]);
    }
    for (const match of body.matchAll(/(?:<#|\b(?:submission|thread|channel|target)\s*[:=]?\s*)(\d{17,20})\b/gi))
        ids.add(match[1]);
    return ids;
}

/** Recheck every resource behind an answer before reusing it, showing it privately or confirming its change. */
export async function checkScope(holder: GuildHolder, actor: string, channel: string, scope?: Scope) {
    const member = await freshStaff(holder, actor);
    if (
        !member ||
        !isFeatureOn(holder, "staffAssistant") ||
        !(await canRead(holder, member, channel)) ||
        (scope?.admin && !admin(member))
    ) {
        throw new RequestError("Your staff or channel access has changed.");
    }
    if (scope) {
        for (const task of scope.checks) checkTask(holder, member, task);
        for (const id of scope.channels) {
            if (!(await canRead(holder, member, id)))
                throw new RequestError("I can’t reopen one of those sources. Start a new request.");
        }
        for (const target of scope.submissions) await resolveTarget(holder, { action: "status", target }, channel, member);
    }
    return member;
}

/** Never carry inaccessible evidence into another turn. A fresh mention may start over immediately,
 * but a reference to an earlier prompt must not silently switch to a different target. */
export async function openContext(input: StaffInput) {
    const { holder, actor, channel, prior, origin } = input;
    if (input.personalOnly) return new AgentContext(input, await preferenceMember(holder, actor, channel));
    if (prior) {
        try {
            const member = await checkScope(holder, actor, channel, prior.scope);
            if (origin) await checkAudience(holder, channel, prior.scope);
            return new AgentContext(input, member);
        } catch (error) {
            if (!(error instanceof RequestError)) throw error;
            const store = holder.getBot().getTempDataStore?.();
            const key = historyKey(holder, actor, channel, origin ? "mention" : "private");
            if (store?.getEntry(key)?.data === prior) store?.removeEntry(key);
            if (prior.prompt && origin?.reference?.messageId === prior.prompt)
                throw new RequestError("I can’t use the earlier sources anymore. Mention me again to start a new request.");
        }
    }
    return new AgentContext({ ...input, prior: undefined }, await checkScope(holder, actor, channel));
}

export class AgentContext {
    readonly scope: Scope;
    readonly direct: Set<string>;
    readonly targets: Set<string>;
    readonly jobs: Set<string>;
    readonly cursors: Record<string, string>;
    /** Only IDs from the currently authorized history lookups, never the raw discussion. */
    readonly messages = new Set<string>();
    update?: Memory["update"];
    constructor(
        readonly input: StaffInput,
        readonly member: GuildMember
    ) {
        const { prior, body, holder } = input;
        this.scope = prior ? structuredClone(prior.scope) : { channels: [], submissions: [], checks: [], admin: false };
        this.direct = explicitChannels(body, holder.getGuildId());
        this.targets = new Set([...this.direct, ...(prior?.targets ?? [])]);
        this.jobs = new Set(prior?.jobs ?? []);
        this.cursors = { ...prior?.cursors };
    }

    async read(channel: string) {
        if (!(await canRead(this.input.holder, this.member, channel))) throw new RequestError("Choose a channel you can read.");
        if (this.input.origin && !(await mayShare(this.input.holder, channel, this.input.channel)))
            throw new RequestError(RESTRICTED);
        if (channel !== this.input.channel && !this.scope.channels.includes(channel)) this.scope.channels.push(channel);
    }
    check(task: Task) {
        const { holder } = this.input;
        checkTask(holder, this.member, task);
        if (!this.scope.checks.some((check) => check.action === task.action))
            this.scope.checks.push({ action: task.action, category: task.category });
    }
    async resolve(task: Task) {
        const { holder, channel } = this.input;
        if (task.target && task.target !== channel && !this.targets.has(task.target)) {
            throw new RequestError("Ask the editor to link that submission, or locate it in the review queue first.");
        }
        const result = await resolveTarget(holder, task, channel, this.member);
        await this.read(result.channel.id);
        if (!this.scope.submissions.includes(result.channel.id)) this.scope.submissions.push(result.channel.id);
        this.targets.add(result.channel.id);
        if (task.target && task.target !== result.channel.id) await this.read(task.target);
        return result;
    }
    memory(answer: string, prompt?: string, clarification = false): Memory {
        const turns = [
            ...(this.input.prior?.turns ?? []),
            { request: modelText(this.input.body, 1500), answer: modelText(answer, 1200) },
        ];
        const supplied = messageLinks(this.input.body).map(link => link.id);
        const sources = messageLinks(answer).map(link => link.id).filter(id =>
            this.messages.has(id) || supplied.includes(id) || this.input.origin?.reference?.messageId === id);
        return {
            turns: turns.slice(-3),
            jobs: [...this.jobs].slice(-24),
            targets: [...this.targets].slice(-24),
            linked: [...new Set([...(this.input.prior?.linked ?? []), ...this.direct])].slice(-24),
            scope: this.scope,
            cursors: { ...this.cursors },
            expires: this.input.prior?.expires ?? Date.now() + STAFF_TTL,
            prompt,
            clarification: clarification ? { sources } : undefined,
            update: this.update,
        };
    }
}
