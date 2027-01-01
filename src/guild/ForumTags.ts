import type { ConfigManager } from "../config/ConfigManager.js";
import { SubmissionConfigs } from "../submissions/SubmissionConfigs.js";
import type { Tag } from "../submissions/Tag.js";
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

export const staleTags = "The tags changed. Reopen the tag picker and choose again.";

/** Resolve all choices against this forum. Existing moderated tags still use a slot when kept automatically. */
export function submissionTags(
    available: readonly Pick<GuildForumTag, "id" | "name" | "moderated">[],
    current: readonly Tag[], requested: readonly string[], canModerate: boolean,
) {
    const offered = new Map(available.map(tag => [tag.id, tag]));
    const ids = new Set(requested);
    for (const id of ids) {
        const tag = offered.get(id);
        if (!tag) return { ok: false as const, message: staleTags };
        if (tag.moderated && !canModerate && !current.some(other => other.id === id)) {
            return { ok: false as const, message: `Only editors can add ${tag.name}.` };
        }
    }
    if (!canModerate) {
        for (const tag of current) if (offered.get(tag.id)?.moderated) ids.add(tag.id);
    }
    if (ids.size > MAX_APPLIED_TAGS) {
        return { ok: false as const, message: "Choose at most five tags, including any existing moderated tags." };
    }
    const tags = [...ids].map(id => ({ id, name: offered.get(id)!.name }));
    const added = tags.filter(tag => !current.some(other => other.id === tag.id)).map(tag => tag.name);
    const removed = current.filter(tag => !ids.has(tag.id)).map(tag => tag.name);
    return { ok: true as const, tags, added, removed };
}

export function tagsForChannel(current: readonly Tag[] | null, available: readonly Tag[]) {
    const dropped: string[] = [];
    const moved: Tag[] = [];
    for (const tag of current ?? []) {
        const match = available.find(other => other.name === tag.name);
        if (match) moved.push({ id: match.id, name: match.name });
        else dropped.push(tag.name);
    }
    return { moved, dropped };
}

/** A tag ID belongs to one forum. Update both settings before any reply or autosave can intervene. */
export function moveSubmissionTags(config: ConfigManager, channelId: string, available: readonly Tag[]): string[] {
    const current = config.getConfig(SubmissionConfigs.TAGS);
    const { moved, dropped } = tagsForChannel(current, available);
    config.setConfig(SubmissionConfigs.ARCHIVE_CHANNEL_ID, channelId);
    if (current?.length) config.setConfig(SubmissionConfigs.TAGS, moved);
    return dropped;
}
