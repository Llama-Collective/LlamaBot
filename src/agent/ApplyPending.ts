import { prepareReviewEdit } from "../review/ReviewChange.js";
import { ChannelType, type ForumChannel, type GuildForumTag, type Interaction, type Snowflake } from "discord.js";
import type { GuildHolder } from "../GuildHolder.js";
import { canEditSubmission, canSetPrivilegedTags } from "../permissions/Permissions.js";
import type { Attachment, BaseAttachment } from "../submissions/Attachment.js";
import type { Author } from "../submissions/Author.js";
import type { Image } from "../submissions/Image.js";
import { RevisionType } from "../submissions/Revision.js";
import { DraftChanged } from "../submissions/RevisionManager.js";
import { saveDraft, type NewRevision } from "../submissions/RevisionPosting.js";
import type { Submission } from "../submissions/Submission.js";
import { SubmissionConfigs } from "../submissions/SubmissionConfigs.js";
import { SubmissionStatus } from "../submissions/SubmissionStatus.js";
import type { PendingChange, RevisionSource } from "../submissions/SubmissionState.js";
import { openChecklist } from "./PendingStore.js";
import type { Tag } from "../submissions/Tag.js";
import { reclassifyAuthors } from "../utils/AuthorLookup.js";
import { getAuthorKey } from "../utils/AuthorUtils.js";
import type { StyleInfo, SubmissionRecords } from "../utils/MarkdownUtils.js";
import { tagReferencesInSubmissionRecords } from "../utils/ReferenceUtils.js";

/**
 * Applies a confirmed change (decision 68) exactly as the button or menu the person would otherwise press: the same
 * permission checks (canEditSubmission, and canSetPrivilegedTags for privileged tags), the same settings written, the
 * same processing of images and attachments, then the panel redrawn and the review checked. A confirmed edit after
 * setup gets the same short thread notice as a picker edit. The detailed receipt goes to the person who confirmed.
 */

/** Applies the change for the person who confirmed it; the answer to show them. */
export async function applyPending(interaction: Interaction, submission: Submission, change: PendingChange): Promise<{ ok: boolean; message: string }> {
    if (!canEditSubmission(interaction, submission)) return { ok: false, message: "You do not have permission to change this submission." };
    if (submission.getConfigManager().getConfig(SubmissionConfigs.STATUS) === SubmissionStatus.REJECTED)
        return { ok: false, message: "Rejected submissions cannot be edited." };
    switch (change.kind) {
        case "checklist": {
            const open = openChecklist(submission, change);
            if (!open) return { ok: false, message: "Those questions are already answered. Your choices are unchanged." };
            return applyChecklist(interaction, submission, open);
        }
        case "authors": return applyAuthors(submission, change.add, change.remove, interaction.user.id);
        case "tags": return applyTagChange(interaction, submission, change.add, change.remove);
        case "channel": return applyChannel(submission, change.archiveChannelId, interaction.user.id);
        case "edit": return applyEdit(submission, interaction.user.id, change.baseRevisionId, change.records, change.styles, change.source, change.summary);
        case "adopt":
        case "alt":
            return { ok: false, message: "This change is not available here." };
    }
}

async function forum(holder: GuildHolder, channelId: Snowflake): Promise<ForumChannel | null> {
    if (!channelId) return null;
    const channel = await holder.getGuild().channels.fetch(channelId).catch(() => null);
    return channel && channel.type === ChannelType.GuildForum ? channel : null;
}

async function applyChecklist(interaction: Interaction, submission: Submission, change: Extract<PendingChange, { kind: "checklist" }>): Promise<{ ok: boolean; message: string }> {
    const config = submission.getConfigManager();
    const holder = submission.getGuildHolder();
    if ((change.imageIds && submission.imagesProcessing) || (change.attachmentIds && submission.attachmentsProcessing)) {
        return { ok: false, message: "Files are being processed. Try again in a moment." };
    }
    const done: string[] = [];
    const problems: string[] = [];

    if (change.authors && change.authors.length > 0) {
        config.setConfig(SubmissionConfigs.AUTHORS, await reclassifyAuthors(holder, change.authors));
        done.push("authors");
    }
    if (change.archiveChannelId) {
        const result = await applyChannel(submission, change.archiveChannelId);
        if (result.ok) done.push("channel"); else problems.push(result.message);
    }
    if (change.tags) {
        const channel = await forum(holder, config.getConfig(SubmissionConfigs.ARCHIVE_CHANNEL_ID));
        if (!channel) problems.push("Tags were not set: the archive channel was not found.");
        else {
            setTags(interaction, submission, channel, change.tags.map(tag => tag.id));
            done.push("tags");
        }
    }
    if (change.imageIds || change.attachmentIds) {
        submission.clearAttachmentsCache();
        const found = await submission.getAttachments().catch(() => [] as BaseAttachment[]);
        const pick = <T extends BaseAttachment>(ids: readonly string[], current: readonly T[]): T[] =>
            ids.map(id => current.find(file => file.id === id) ?? found.find(file => file.id === id) as T | undefined).filter((file): file is T => !!file);
        if (change.imageIds) {
            const images = pick<Image>(change.imageIds, config.getConfig(SubmissionConfigs.IMAGES) ?? []);
            config.setConfig(SubmissionConfigs.IMAGES, images);
            try {
                await submission.processImages();
                done.push("images");
            } catch (error) {
                problems.push(`Images could not be processed: ${error instanceof Error ? error.message : error}`);
            }
        }
        if (change.attachmentIds) {
            const attachments = pick<Attachment>(change.attachmentIds, config.getConfig(SubmissionConfigs.ATTACHMENTS) ?? []);
            config.setConfig(SubmissionConfigs.ATTACHMENTS, attachments);
            try {
                await submission.processAttachments();
                if (submission.shouldOptimizeAttachments()) await submission.optimizeAttachments();
                done.push("attachments");
            } catch (error) {
                problems.push(`Attachments could not be processed: ${error instanceof Error ? error.message : error}`);
            }
        }
    }
    await submission.save();
    await submission.statusUpdated();
    submission.checkReview().catch(error => console.error("Failed to check the review:", error));
    if (done.includes("authors")) await submission.onAuthorsUpdated();
    const message = [done.length > 0 ? `Set ${done.join(", ")}.` : "Nothing was set.", ...problems].join("\n");
    return { ok: done.length > 0, message };
}

async function applyAuthors(submission: Submission, add: readonly Author[], remove: readonly string[], by: Snowflake): Promise<{ ok: boolean; message: string }> {
    const config = submission.getConfigManager();
    const current: Author[] = config.getConfig(SubmissionConfigs.AUTHORS) ?? await submission.getPotentialAuthorsFromMessageContent();
    const keys = new Set(remove);
    const next: Author[] = current.filter(author => !keys.has(getAuthorKey(author)));
    for (const author of add) {
        if (!next.some(other => getAuthorKey(other) === getAuthorKey(author))) next.push(author);
    }
    const save = prepareReviewEdit(submission, by, "Credits");
    config.setConfig(SubmissionConfigs.AUTHORS, await reclassifyAuthors(submission.getGuildHolder(), next));
    await save();
    await submission.statusUpdated();
    submission.checkReview().catch(error => console.error("Failed to check the review:", error));
    await submission.onAuthorsUpdated();
    return { ok: true, message: "Authors updated." };
}

/**
 * The tags set as the tags menu sets them: only tags the archive channel offers; without canSetPrivilegedTags,
 * privileged tags are neither added nor removed.
 */
function setTags(interaction: Interaction, submission: Submission, channel: ForumChannel, wanted: readonly string[]): { added: string[]; removed: string[] } {
    const config = submission.getConfigManager();
    const current = config.getConfig(SubmissionConfigs.TAGS) ?? [];
    const ids = new Set(wanted.filter(id => channel.availableTags.some(tag => tag.id === id)));
    if (!canSetPrivilegedTags(interaction, submission)) {
        const privileged = new Set(channel.availableTags.filter(tag => tag.moderated).map(tag => tag.id));
        for (const id of privileged) ids.delete(id);
        for (const tag of current) if (privileged.has(tag.id)) ids.add(tag.id);
    }
    const tags: Tag[] = [...ids].map(id => ({ id, name: channel.availableTags.find(tag => tag.id === id)?.name ?? current.find(tag => tag.id === id)?.name ?? "Unknown Tag" }));
    const added = tags.filter(tag => !current.some(other => other.id === tag.id)).map(tag => tag.name);
    const removed = current.filter(tag => !ids.has(tag.id)).map(tag => tag.name);
    config.setConfig(SubmissionConfigs.TAGS, tags);
    return { added, removed };
}

async function applyTagChange(interaction: Interaction, submission: Submission, add: readonly string[], remove: readonly string[]): Promise<{ ok: boolean; message: string }> {
    const config = submission.getConfigManager();
    const channel = await forum(submission.getGuildHolder(), config.getConfig(SubmissionConfigs.ARCHIVE_CHANNEL_ID));
    if (!channel) return { ok: false, message: "Set the archive channel first." };
    const touched = [...add, ...remove].map(id => channel.availableTags.find(tag => tag.id === id)).filter((tag): tag is GuildForumTag => tag !== undefined);
    if (touched.some(tag => tag.moderated) && !canSetPrivilegedTags(interaction, submission)) {
        return { ok: false, message: `Only editors can change ${touched.filter(tag => tag.moderated).map(tag => tag.name).join(", ")}.` };
    }
    const current = (config.getConfig(SubmissionConfigs.TAGS) ?? []).map(tag => tag.id);
    const wanted = [...current.filter(id => !remove.includes(id)), ...add.filter(id => !current.includes(id))];
    const save = prepareReviewEdit(submission, interaction.user.id, "Tags");
    const { added, removed } = setTags(interaction, submission, channel, wanted);
    await save();
    await submission.statusUpdated();
    submission.checkReview().catch(error => console.error("Failed to check the review:", error));
    const parts = [added.length ? `added ${added.join(", ")}` : "", removed.length ? `removed ${removed.join(", ")}` : ""].filter(part => part);
    return { ok: true, message: parts.length ? `Tags: ${parts.join(" and ")}.` : "The tags were already so." };
}

/** The archive channel set as its menu sets it, with the tags moved to the new channel's tags of the same name. */
async function applyChannel(submission: Submission, channelId: Snowflake, by?: Snowflake): Promise<{ ok: boolean; message: string }> {
    const holder = submission.getGuildHolder();
    const known = await holder.getRepositoryManager().getChannelReferences();
    const channel = known.some(ref => ref.id === channelId) ? await forum(holder, channelId) : null;
    if (!channel) return { ok: false, message: "That archive channel was not found." };
    const config = submission.getConfigManager();
    const save = by ? prepareReviewEdit(submission, by, "Channel") : null;
    config.setConfig(SubmissionConfigs.ARCHIVE_CHANNEL_ID, channelId);
    const tags = config.getConfig(SubmissionConfigs.TAGS);
    const dropped: string[] = [];
    if (tags !== null && tags.length > 0) {
        const moved: Tag[] = [];
        for (const tag of tags) {
            const same = channel.availableTags.find(other => other.name === tag.name);
            if (same) moved.push({ name: same.name, id: same.id }); else dropped.push(tag.name);
        }
        config.setConfig(SubmissionConfigs.TAGS, moved);
    }
    if (save) {
        await save();
        await submission.statusUpdated();
        submission.checkReview().catch(error => console.error("Failed to check the review:", error));
    }
    return { ok: true, message: `Archive channel set to <#${channelId}>.${dropped.length ? ` Tags not in that channel were removed: ${dropped.join(", ")}.` : ""}` };
}

/**
 * An update to the draft, made by the person who confirmed or accepted it, as the edit modal makes one. Refused
 * when the post changed since the edit was proposed, so an old proposal never undoes someone's later work.
 */
export async function applyEdit(submission: Submission, by: Snowflake, baseRevisionId: Snowflake | null, records: SubmissionRecords, styles: Record<string, StyleInfo>, source: RevisionSource, summary: string): Promise<{ ok: boolean; message: string }> {
    const revisions = submission.getRevisionsManager();
    const currentRef = revisions.getCurrentRevision();
    if (!currentRef || currentRef.id !== baseRevisionId) return { ok: false, message: "The post changed since this edit was proposed. Discard it and ask again." };
    const base = await revisions.getRevisionById(currentRef.id);
    if (!base) return { ok: false, message: "The draft is unavailable." };
    const holder = submission.getGuildHolder();
    const draft: NewRevision = {
        type: RevisionType.LLM,
        parentRevision: base.id,
        timestamp: Date.now(),
        records,
        styles,
        references: await tagReferencesInSubmissionRecords(records, base.references, holder, submission.getId()).catch(error => {
            console.error("Failed to tag references:", error);
            return base.references;
        }),
    };
    try {
        await saveDraft(submission, draft, { by, source, summary });
    } catch (error) {
        if (error instanceof DraftChanged) return { ok: false, message: error.message };
        throw error;
    }
    await submission.statusUpdated();
    return { ok: true, message: "The post was edited." };
}
