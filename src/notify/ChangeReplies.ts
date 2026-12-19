import {
    MessageFlags,
    type InteractionDeferReplyOptions,
    type InteractionReplyOptions,
    type MessageCreateOptions,
    type MessagePayload,
} from "discord.js";
import { isFeatureOn } from "../features/Features.js";
import type { GuildHolder } from "../GuildHolder.js";
import { answerEphemeral, type Answerable } from "../interaction/Reply.js";
import { routeNotice } from "./NoticePolicy.js";
import { Notifier } from "./Notifier.js";

/** The panel gives reviewers a compact public notice. Only the person editing needs the detailed receipt. */
export function privateReceipt(holder: GuildHolder): boolean {
    return changesArePrivate(holder) || isFeatureOn(holder, "panel");
}

export function editReceipt(holder: GuildHolder, options: string | InteractionReplyOptions) {
    return privateReceipt(holder) ? privateReply(options) : options;
}

/** Whether replies announcing a change are shown only to the person who made it. */
export function changesArePrivate(holder: GuildHolder): boolean {
    return isFeatureOn(holder, "quietBot");
}

/**
 * The options for a reply or follow-up announcing a change: the caller's, unchanged, with quietBot off; with it on,
 * the same message shown only to the person who acted, mentioning nobody (embeds stay suppressed where they were).
 */
export function changeReply(holder: GuildHolder, options: string | InteractionReplyOptions): string | InteractionReplyOptions {
    return changesArePrivate(holder) ? privateReply(options) : options;
}

function privateReply(options: string | InteractionReplyOptions): InteractionReplyOptions {
    const base: InteractionReplyOptions = typeof options === "string" ? { content: options } : options;
    const suppressEmbeds = suppressesEmbeds(base.flags);
    return {
        ...base,
        flags: suppressEmbeds ? [MessageFlags.Ephemeral, MessageFlags.SuppressEmbeds] : [MessageFlags.Ephemeral],
        allowedMentions: { parse: [] },
    };
}

/** Whether reply flags (one flag, a list of flags or a bit field number, as callers write them) suppress embeds. */
export function suppressesEmbeds(flags: unknown): boolean {
    const list: unknown[] = Array.isArray(flags) ? flags : [flags];
    return list.some(flag => flag === "SuppressEmbeds" || (typeof flag === "number" && (flag & MessageFlags.SuppressEmbeds) !== 0));
}

/** The deferReply options for a handler whose answer announces a change: private with quietBot on, as today otherwise. */
export function changeDefer(holder: GuildHolder): InteractionDeferReplyOptions {
    return changesArePrivate(holder) ? { flags: MessageFlags.Ephemeral } : {};
}

type Channel = { readonly id: string; send(options: string | MessagePayload | MessageCreateOptions): Promise<unknown> };

/**
 * A line in the thread saying what someone changed (category `activity`): posted as today, or, in a quiet archive,
 * the same words answered only to the person who acted. Never throws in a quiet archive (a failure is logged).
 */
export async function postActivity(
    holder: GuildHolder,
    interaction: Answerable,
    channel: Channel,
    options: MessageCreateOptions & { content: string },
): Promise<void> {
    if (!privateReceipt(holder) && routeNotice(holder, "activity", channel.id) === "post") {
        await Notifier.send("activity", channel, options);
        return;
    }
    await answerEphemeral(interaction, options.content);
}
