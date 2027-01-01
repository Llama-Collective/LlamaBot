import { checkThread, outbound, singleMessage, type Delivery } from "../ui/Outbound.js";
import type {
    ForumThreadChannel,
    GuildForumThreadCreateOptions,
    GuildForumThreadManager,
    Message,
    MessageCreateOptions,
    MessagePayload,
    MessageReplyOptions,
    WebhookMessageCreateOptions,
} from "discord.js";

/**
 * Every post the bot makes that is not the direct answer to an interaction or a command goes through here
 * (plans/CREA_LLAMABOT_DEVICE_TESTING_2026-12-17.md §16.2 R4, §11.2 rule 0: the bot never speaks unasked). Each post
 * names its category, so the quiet-bot work (§11.7) can decide in one place, per category and archive, what is still
 * posted, what becomes a panel line or a DM, and what is dropped. Preflight the whole payload before the first write.
 */
export type NoticeCategory =
    /** A submission thread's pinned status panel, and a dictionary thread's status message, when first posted. */
    | "panel"
    /** A submission's status changing: needs endorsement, ready to publish, on hold, retracted, tags changed on the post, republished. */
    | "status"
    /** The editor picked by editor rotation for a new submission (a ping). */
    | "assignment"
    /** Members subscribed to an archive channel, mentioned when a submission is ready for them. */
    | "subscribers"
    /** A submission's revision messages, and the replies to someone asking the AI to revise one. */
    | "revision"
    /** The one-time suggestion, under a submission's first draft, to test it in Crea. */
    | "crea"
    | "crea-finding"
    /** A public line in the thread saying what someone just changed through a button, menu or modal. */
    | "activity"
    /** A file someone uploaded through a modal, posted to the thread under their name by a webhook. */
    | "upload"
    /** The temporary reply asking what to do with an upload in a submission thread. */
    | "upload-prompt"
    /** One public receipt for a saved edit to a reviewable submission. */
    | "review-change"
    /** An explicit hold or release shared with everyone reviewing the submission. */
    | "review-hold"
    /** The archive post: its thread, its continuation and upload messages, and its mirrored comments. */
    | "publish"
    /** The archive's update and retraction log channel. */
    | "archive-log"
    /** A comment on the published post added or deleted, noted in the submission thread. */
    | "comments"
    /** Embeds for the archive entries and Discord servers a message mentions, in reply to it. */
    | "autolookup"
    /** The chat AI's replies when someone talks to the bot. */
    | "chat"
    /** The thanks system's replies (point received, self-thanks, thanking the bot). */
    | "thanks"
    /** Anti-spam, honeypot, anti-nuke, alt-account and timeout notices, in the channel or the mod log. */
    | "moderation"
    /** A warning in a dictionary thread that its terms duplicate another entry's. */
    | "dictionary"
    /** Accepted checks and the status of a member's own proposal in the configured testing forum. */
    | "guide"
    /** What a command or modal posts to the channel beyond its own reply: progress, results in parts, templates. */
    | "command-output"
    /** Threads recreated by the import tasks, posted by webhook. */
    | "import"
    /** Messages copied by /moveconvo (webhook) and its notices and confirmation in both channels. */
    | "move-convo"
    /** Staff-channel posts of the bot's own features: the review board, the weekly digests, guide proposals (plan §16.7). */
    | "digest";

type SendOptions = string | MessagePayload | MessageCreateOptions;
type ReplyOptions = string | MessagePayload | MessageReplyOptions;
type WebhookSendOptions = string | MessagePayload | WebhookMessageCreateOptions;

type ChannelTarget = { send(options: SendOptions): Promise<unknown> };
type ReplyTarget = { reply(options: ReplyOptions): Promise<unknown> };
type WebhookTarget = { send(options: WebhookSendOptions): Promise<unknown> };

/** What the target's own method gives back (a channel in a guild gives Message<true>, and so on). */
type Sent<C> = C extends { send(options: SendOptions): Promise<infer M> } ? M : never;
type Replied<M> = M extends { reply(options: ReplyOptions): Promise<infer R> } ? R : never;
type WebhookSent<W> = W extends { send(options: WebhookSendOptions): Promise<infer M> } ? M : never;

const posted = new Map<NoticeCategory, number>();

function count(category: NoticeCategory): void {
    posted.set(category, (posted.get(category) ?? 0) + 1);
}

/** A tracked draft, archive or move must never acquire extra message IDs outside its own transaction. */
function delivery(category: NoticeCategory): Delivery {
    switch (category) {
        case "move-convo": case "publish": case "import": case "revision": case "upload": return "exact";
        case "chat": case "autolookup": case "command-output": case "comments": case "moderation": return "split";
        default: return "single";
    }
}

export class Notifier {
    /** Posts to a channel, thread or user (a DM). */
    static async send<C extends ChannelTarget>(category: NoticeCategory, channel: C, options: SendOptions): Promise<Sent<C>> {
        let sent: unknown;
        for (const part of await outbound(options, delivery(category))) {
            count(category);
            sent = await channel.send(part as SendOptions);
        }
        return sent as Sent<C>;
    }

    /** Replies to someone's message (not an interaction: those are answered, not notified). */
    static async reply<M extends ReplyTarget>(category: NoticeCategory, message: M, options: ReplyOptions): Promise<Replied<M>> {
        let sent: unknown;
        for (const part of await outbound(options, delivery(category))) {
            count(category);
            sent = await message.reply(part as ReplyOptions);
        }
        return sent as Replied<M>;
    }

    /** Posts through a webhook, under another name. */
    static async webhook<W extends WebhookTarget>(category: NoticeCategory, webhook: W, options: WebhookSendOptions): Promise<WebhookSent<W>> {
        const checked = await singleMessage(options, category !== "comments");
        count(category);
        return webhook.send(checked as WebhookSendOptions) as Promise<WebhookSent<W>>;
    }

    /** Forwards someone's message to another channel. */
    static forward(category: NoticeCategory, message: Message, channel: Parameters<Message["forward"]>[0]): Promise<Message> {
        count(category);
        return message.forward(channel);
    }

    /** Starts a post (a thread and its first message) in a forum channel. */
    static async forumPost(category: NoticeCategory, forum: { threads: GuildForumThreadManager }, options: GuildForumThreadCreateOptions): Promise<ForumThreadChannel> {
        checkThread(options.name, options.appliedTags);
        const message = await singleMessage(options.message, true) as GuildForumThreadCreateOptions["message"];
        count(category);
        return forum.threads.create(message === options.message ? options : { ...options, message });
    }

    /** How many posts each category has made since the bot started. */
    static counts(): ReadonlyMap<NoticeCategory, number> {
        return posted;
    }
}
