import type { GuildForumTag } from "discord.js";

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
    return required.map(t => available.find(tag => tag.name === t.name) || t).concat(others);
}
