import type { GuildForumTag } from "discord.js";
import { checkText, MAX_APPLIED_TAGS, MAX_FORUM_TAGS, MAX_TAG_NAME, requireLimit } from "../ui/DiscordLimits.js";

/** Reject a configuration that would require dropping a forum's existing tags. */
export function checkedForumTags<T extends {name:string}>(tags:T[]):T[] {
    requireLimit(tags.length <= MAX_FORUM_TAGS, "This forum would have over 20 tags. Free a slot before adding another tag.");
    for(const tag of tags) checkText(tag.name,MAX_TAG_NAME,"Each forum tag");
    return tags;
}

/** Keep all member-selected tags. Give LlamaBot's new status tags just the slots that remain. */
export function statusTags(wanted:readonly string[], independent:readonly string[]):string[] {
    const keep = [...new Set(independent.filter(Boolean))].slice(0, MAX_APPLIED_TAGS);
    const room = MAX_APPLIED_TAGS - keep.length;
    return [...new Set(wanted.filter(id=>id && !keep.includes(id)))].slice(0,room).concat(keep);
}

/** The status tags of the dictionary forum (moderated: only staff can set them). */
export const DICTIONARY_STATUS_TAGS: GuildForumTag[] = [
    { name: 'Pending', emoji: { name: '🕒' }, moderated: true },
    { name: 'Approved', emoji: { name: '✅' }, moderated: true },
    { name: 'Rejected', emoji: { name: '🚫' }, moderated: true },
] as GuildForumTag[];

/**
 * A forum's tags with the required ones first, in their order: a required tag the forum already has is kept as it is
 * (by name, so its id and settings stay), a missing one is added; the forum's other tags follow, in their order.
 */
export function mergeForumTags<T extends { name: string }>(required: readonly T[], available: readonly T[]): T[] {
    const others = available.filter(tag => !required.some(t => t.name === tag.name));
    return checkedForumTags(required.map(t => available.find(tag => tag.name === t.name) || t).concat(others));
}
