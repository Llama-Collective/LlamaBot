import { createHash } from "node:crypto";
import {
    ButtonStyle, ChannelType, MessageFlags, PermissionFlagsBits, RESTJSONErrorCodes,
    type AnyThreadChannel, type ForumChannel, type Interaction, type Message,
} from "discord.js";
import { one } from "../components/CustomIds.js";
import { GuildConfigs } from "../config/GuildConfigs.js";
import { isFeatureOn } from "../features/Features.js";
import { checkedForumTags, statusTags } from "../guild/ForumTags.js";
import type { GuildHolder } from "../GuildHolder.js";
import { Notifier } from "../notify/Notifier.js";
import { button, buttons, card, clip, silent } from "../ui/Design.js";
import { checkedEdit } from "../ui/Outbound.js";
import { WorkQueue } from "../utils/WorkQueue.js";
import { decisionFooter, reviewerName } from "./GuideAccess.js";
import { categoryName } from "./GuideFields.js";
import { GuideBotState, type GuidePost } from "./GuideState.js";
import { readGuides } from "./GuideStore.js";
import { kindLabels, scopeKey, strengthHelp, strengthLabels, type GuideItem } from "./GuideTypes.js";

export const forumIds = { review: one("gf-review"), reject: one("gf-reject"), edit: one("gf-edit") };
const names = { pending: "Pending", accepted: "Accepted", rejected: "Rejected" };
const scopes = { server: "Whole server", category: "Category only" };
const tagIcons = new Map([
    [names.pending, "🕒"], [names.accepted, "✅"], [names.rejected, "🚫"],
    [kindLabels["test-set"], "🧪"], [kindLabels.procedure, "📋"], [kindLabels.check, "☑️"],
    [kindLabels.pitfall, "⚠️"], [kindLabels.limit, "🚧"],
    [strengthLabels.must, "❗"], [strengthLabels.should, "⭐"], [strengthLabels.consider, "💡"],
    [scopes.server, "🌐"], [scopes.category, "📁"],
]);
const queues = new WeakMap<GuildHolder, WorkQueue>();
export function forumQueue(holder: GuildHolder) {
    const queue = queues.get(holder) ?? new WorkQueue();
    queues.set(holder, queue);
    return queue;
}

export function guideForumId(holder: GuildHolder) {
    const config = holder.getConfigManager();
    const id = config.getConfig(GuildConfigs.GUIDE_FORUM_ID);
    if (!id || !isFeatureOn(holder, "testingGuides") || id === config.getConfig(GuildConfigs.SUBMISSION_CHANNEL_ID) ||
        id === config.getConfig(GuildConfigs.DICTIONARY_CHANNEL_ID)) return;
    return id;
}

/** Reading the approved instructions never depends on membership in the discussion forum. */
export async function visibleGuideForum(holder: GuildHolder, viewer?: Interaction) {
    const id = guideForumId(holder);
    if (!id || !viewer?.inCachedGuild() || viewer.guildId !== holder.getGuildId()) return;
    const channel = await holder.getGuild().channels.fetch(id).catch(() => null);
    if (!channel || channel.type !== ChannelType.GuildForum || channel.guildId !== holder.getGuildId() ||
        holder.getConfigManager().getConfig(GuildConfigs.ARCHIVE_CATEGORY_IDS).includes(channel.parentId ?? "")) return;
    if (channel.permissionsFor(viewer.member)?.has(PermissionFlagsBits.ViewChannel | PermissionFlagsBits.ReadMessageHistory)) return id;
}

export function isGuideThread(holder: GuildHolder, thread: AnyThreadChannel) {
    return thread.guildId === holder.getGuildId() && thread.type === ChannelType.PublicThread &&
        !!thread.parentId && thread.parentId === guideForumId(holder) && thread.parent?.type === ChannelType.GuildForum &&
        !holder.getConfigManager().getConfig(GuildConfigs.ARCHIVE_CATEGORY_IDS).includes(thread.parent.parentId ?? "");
}

export function guidePosts(holder: GuildHolder) {
    return holder.getBotState().getConfig(GuideBotState.POSTS);
}

/** One small receipt per item. Discord owns the discussion, Git owns accepted instructions. */
export async function rememberPost(holder: GuildHolder, id: string, post: GuidePost) {
    const state = holder.getBotState();
    state.setConfig(GuideBotState.POSTS, { ...guidePosts(holder), [id]: post });
    await state.saveConfigOrThrow();
}

export function forumAddress(holder: GuildHolder, id?: string) {
    const forum = guideForumId(holder);
    if (!forum) return;
    const post = id ? guidePosts(holder)[id] : undefined;
    if (id && (!post || post.removed || post.forum !== forum || post.status !== "accepted")) return;
    return `https://discord.com/channels/${holder.getGuildId()}/${post?.thread ?? forum}`;
}

function title(item: GuideItem) {
    const text = item.text.replace(/[*_`~#\[\]]/g, "").replace(/\s+/g, " ").trim();
    return clip(text.split(/(?<=[.!?])\s+/)[0].replace(/\.$/, "") || "Testing check", 100);
}

function tagIds(forum: ForumChannel, status: GuidePost["status"], item?: GuideItem) {
    const wanted = status === "retired" ? [] : [names[status]];
    if (status === "accepted" && item) {
        wanted.push(kindLabels[item.kind], strengthLabels[item.strength], item.scope.guild ? scopes.server : scopes.category);
    }
    return wanted.map(name => {
        const tag = forum.availableTags.find(tag => tag.name === name);
        if (!tag) throw new Error(`The testing guide forum is missing the ${name} tag.`);
        return tag.id;
    });
}

const sameTags = (before: readonly string[] | undefined, after: readonly string[]) =>
    before?.length === after.length && after.every(tag => before.includes(tag));

async function ensureTags(forum: ForumChannel) {
    const missing = [...tagIcons.keys()].filter(name => !forum.availableTags.some(tag => tag.name === name));
    // Keep existing tag IDs, order, and any icon the server has already chosen.
    const existing = forum.availableTags.map(tag => {
        const name = tagIcons.get(tag.name);
        return name && !tag.emoji ? { ...tag, emoji: { id: null, name } } : tag;
    });
    if (!missing.length && existing.every((tag, index) => tag === forum.availableTags[index])) return forum;
    const additions = missing.map(name => ({ name, moderated: true, emoji: { id: null, name: tagIcons.get(name)! } }));
    return forum.setAvailableTags(checkedForumTags([...existing, ...additions]), "Add testing check filters and icons");
}

async function publishedCard(holder: GuildHolder, item: GuideItem) {
    const channels = await holder.getRepositoryManager().getChannelReferences();
    const scope = categoryName(scopeKey(item.scope), channels);
    const retired = item.status === "retired";
    const details = [kindLabels[item.kind], strengthLabels[item.strength], strengthHelp[item.strength]].join(" · ");
    const info = [
        `Applies to **${scope}**`,
        details,
        item.scope.tags?.length && `Tags · ${item.scope.tags.join(", ")}`,
        item.scope.version && `Version · ${item.scope.version}`,
    ].filter(Boolean).join("\n");
    const embed = card(retired ? "Retired testing check" : "Accepted testing check", retired ? "muted" : "ready", info)
        .setFooter({ text: await decisionFooter(holder, item) });
    return {
        content: retired ? `This check is no longer in use.\n~~${item.text}~~` : item.text,
        embeds: [embed], allowedMentions: silent,
        components: retired ? [] : [buttons(button(forumIds.edit.write(item.id), "Edit guide item"))],
    };
}

async function proposalPanel(holder: GuildHolder, id: string, post: GuidePost) {
    const rejected = post.status === "rejected";
    const name = rejected && post.decidedBy ? await reviewerName(holder, post.decidedBy) : undefined;
    const description = rejected ? "This proposal was declined. The discussion stays here."
        : "Discuss the proposed test here. A guide maintainer can edit the instruction, choose where it applies and accept it.";
    const embed = card(rejected ? "Rejected" : "Pending review", rejected ? "muted" : "waiting", description);
    if (name) embed.setFooter({ text: `Rejected by ${name}` });
    return {
        embeds: [embed], allowedMentions: silent,
        components: rejected ? [] : [buttons(
            button(forumIds.review.write(id), "Review & accept", ButtonStyle.Success),
            button(forumIds.reject.write(id), "Reject", ButtonStyle.Secondary),
        )],
    };
}

function version(post: GuidePost, item?: GuideItem) {
    return createHash("sha256").update(JSON.stringify([1, post.status, item?.text, item?.scope, item?.kind, item?.strength,
        item?.history.length])).digest("hex").slice(0, 20);
}

function matchingControl(message: Message, bot: string, id: string) {
    return message.author.id === bot && !message.webhookId && message.components.some(row =>
        "components" in row && row.components.some(control => "customId" in control &&
            (control.customId === forumIds.edit.write(id) || control.customId === forumIds.review.write(id))));
}

/** Update only the bot's own message. Preserve discussion, unrelated tags and prior archive state. */
async function refreshPost(holder: GuildHolder, id: string, post: GuidePost, item?: GuideItem, known?: AnyThreadChannel, source?: ForumChannel) {
    if (post.removed || post.forum !== guideForumId(holder)) return;
    const current = post.message && post.rendered === version(post, item);
    if (current && !known && source && sameTags(post.labels, tagIds(source, post.status, item))) return;
    const guild = holder.getGuild();
    const thread = known ?? await guild.channels.fetch(post.thread, { force: true }).catch(error => {
        if (error.code !== RESTJSONErrorCodes.UnknownChannel) throw error;
        return null;
    });
    if (!thread) {
        await rememberPost(holder, id, { ...post, removed: true });
        return;
    }
    if (!thread.isThread() || thread.id !== post.thread || !isGuideThread(holder, thread) || thread.parent?.type !== ChannelType.GuildForum) return;
    const bot = holder.getBot().client.user!.id;
    const forum = source ?? await ensureTags(thread.parent);
    const requested = tagIds(forum, post.status, item);
    const managed = new Set(forum.availableTags.filter(tag => tagIcons.has(tag.name)).map(tag => tag.id));
    const tags = statusTags(requested, thread.appliedTags.filter(id => !managed.has(id)));
    if (requested.length && !tags.includes(requested[0])) throw new Error("No slot for a testing guide status tag.");
    const changeTags = !sameTags(thread.appliedTags, tags);
    if (current && !changeTags) {
        if (!sameTags(post.labels, requested)) await rememberPost(holder, id, { ...post, labels: requested });
        return;
    }
    const archived = thread.archived;
    if (post.forum !== guideForumId(holder)) return;
    if (archived) await thread.setArchived(false);
    try {
        if (current) {
            // Existing discussions gain the new filters without an edit to their contents.
            await thread.setAppliedTags(tags);
            await rememberPost(holder, id, { ...post, labels: requested });
            return;
        }
        const body = item ? await publishedCard(holder, item) : await proposalPanel(holder, id, post);
        let owned: Message | undefined;
        if (post.message) {
            owned = await thread.messages.fetch({ message: post.message, force: true }).catch(error => {
                if (error.code !== RESTJSONErrorCodes.UnknownMessage) throw error;
                return undefined;
            });
            if (owned && (owned.author.id !== bot || owned.webhookId || owned.channelId !== post.thread)) {
                throw new Error("The testing guide status message no longer belongs to this bot.");
            }
        } else if (post.member) {
            // Recover a just-sent panel if saving the receipt or the Discord response was interrupted.
            const messages = await thread.messages.fetch({ after: thread.id, limit: 25 });
            owned = messages.find(message => matchingControl(message, bot, id));
        }
        if (post.forum !== guideForumId(holder)) return;
        let message = owned?.id;
        if (owned) await thread.messages.edit(owned.id, await checkedEdit(body));
        else if (post.member) {
            const sent = await Notifier.send("guide", thread, { ...body, flags: MessageFlags.SuppressNotifications });
            message = sent.id;
            await rememberPost(holder, id, { ...post, message, rendered: undefined });
        } else return;
        if (item && !post.member && thread.name !== title(item)) await thread.setName(title(item));
        if (changeTags) await thread.setAppliedTags(tags);
        await rememberPost(holder, id, { ...post, message, rendered: version(post, item), labels: requested });
    } finally {
        if (archived) await thread.setArchived(true);
    }
}

async function registerMember(holder: GuildHolder, thread: AnyThreadChannel, starter: Message) {
    if (!isGuideThread(holder, thread) || starter.id !== thread.id || starter.channelId !== thread.id ||
        starter.author.bot || starter.system || starter.webhookId || starter.messageSnapshots?.size) return;
    const id = "g-" + thread.id;
    const previous = guidePosts(holder)[id];
    if (previous) return;
    const post: GuidePost = { forum: thread.parentId!, thread: thread.id, member: true, status: "pending" };
    await rememberPost(holder, id, post);
    await refreshPost(holder, id, post, undefined, thread);
}

export function receiveGuideProposal(holder: GuildHolder, message: Message) {
    const thread = message.channel;
    if (!thread.isThread() || message.id !== thread.id || !isGuideThread(holder, thread)) return;
    return forumQueue(holder).run(() => registerMember(holder, thread, message));
}

/** A moderator can remove a discussion. Drop its link without recreating it or withdrawing an accepted rule. */
export function guideThreadDeleted(holder: GuildHolder, thread: AnyThreadChannel) {
    if (thread.guildId !== holder.getGuildId() || !thread.parentId || thread.parentId !== guideForumId(holder)) return;
    return forumQueue(holder).run(async () => {
        const record = Object.entries(guidePosts(holder)).find(([, post]) => post.thread === thread.id && post.forum === thread.parentId);
        if (!record) return false;
        await rememberPost(holder, record[0], { ...record[1], removed: true });
        return record[1].status === "accepted";
    });
}

/** Acceptance always wins over a stale Pending receipt, including after an interrupted save. */
export async function refreshDecision(holder: GuildHolder, id: string, post: GuidePost, item?: GuideItem, known?: AnyThreadChannel, forum?: ForumChannel) {
    const next = item ? { ...post, status: item.status === "retired" ? "retired" as const : "accepted" as const } : post;
    if (next.status !== post.status) await rememberPost(holder, id, next);
    await refreshPost(holder, id, next, item, known, forum);
}

/** Only accepted items can start a bot-authored thread. No private proposal, evidence or review note is copied. */
export async function syncGuideForum(holder: GuildHolder, discover = false) {
    const forumId = guideForumId(holder);
    if (!forumId) return;
    await forumQueue(holder).run(async () => {
        if (guideForumId(holder) !== forumId) return;
        const channel = await holder.getGuild().channels.fetch(forumId);
        if (!channel || channel.type !== ChannelType.GuildForum || channel.guildId !== holder.getGuildId() ||
            holder.getConfigManager().getConfig(GuildConfigs.ARCHIVE_CATEGORY_IDS).includes(channel.parentId ?? "")) return;
        const forum = await ensureTags(channel);
        const files = await readGuides(holder);
        const items = new Map(files.items.filter(item => item.status === "accepted" || item.status === "retired").map(item => [item.id, item]));
        const missing = [...items.values()].filter(item => item.status === "accepted" && guidePosts(holder)[item.id]?.forum !== forumId);
        const threads = new Map<string, AnyThreadChannel>();
        // Recover any unrecorded active posts before creating another thread, including after an ambiguous send.
        if (discover || missing.length) {
            const active = await forum.threads.fetchActive();
            const bot = holder.getBot().client.user!.id;
            const tracked = new Set(Object.values(guidePosts(holder)).map(record => record.thread));
            for (const thread of active.threads.values()) {
                if (!isGuideThread(holder, thread)) continue;
                threads.set(thread.id, thread);
                if (tracked.has(thread.id)) continue;
                const starter = await thread.fetchStarterMessage({ force: true });
                if (!starter) continue;
                if (starter.author.id === bot) {
                    const item = missing.find(candidate => matchingControl(starter, bot, candidate.id));
                    if (item && guidePosts(holder)[item.id]?.forum !== forumId) {
                        await rememberPost(holder, item.id, { forum: forumId, thread: thread.id, message: starter.id, status: "accepted", member: false });
                    }
                } else if (discover) await registerMember(holder, thread, starter);
            }
        }
        for (const item of missing) {
            if (guidePosts(holder)[item.id]?.forum === forumId || guideForumId(holder) !== forumId) continue;
            const body = await publishedCard(holder, item);
            const appliedTags = tagIds(forum, "accepted", item);
            const thread = await Notifier.forumPost("guide", forum, {
                name: title(item), appliedTags,
                message: { ...body, flags: MessageFlags.SuppressNotifications },
            });
            const post: GuidePost = { forum: forumId, thread: thread.id, message: thread.id, status: "accepted", member: false };
            await rememberPost(holder, item.id, { ...post, rendered: version(post, item), labels: appliedTags });
        }
        for (const [id, post] of Object.entries(guidePosts(holder))) {
            if (post.forum !== forumId || post.removed) continue;
            const item = items.get(id);
            if (item || post.status === "pending" || post.status === "rejected") {
                await refreshDecision(holder, id, post, item, threads.get(post.thread), forum);
            }
        }
    });
}
