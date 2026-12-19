import { MessageFlags, SnowflakeUtil, type Message, type Snowflake } from "discord.js";
import { RevisionEmbed } from "../embed/RevisionEmbed.js";
import { isFeatureOn } from "../features/Features.js";
import { Notifier } from "../notify/Notifier.js";
import { routeNotice } from "../notify/NoticePolicy.js";
import { isThreadQuiet } from "../notify/ThreadQuiet.js";
import type { SubmissionRecord, SubmissionRecords } from "../utils/MarkdownUtils.js";
import type { Revision } from "./Revision.js";
import type { Submission } from "./Submission.js";
import { SubmissionConfigs } from "./SubmissionConfigs.js";
import type { RevisionLine, RevisionSource } from "./SubmissionState.js";
import { runRevisionHooks } from "./SubmissionHooks.js";

/**
 * The one way a new revision of a submission's post is made (plan §16.7). Without quietBot it does what the bot has
 * always done: the draft is posted as new messages and the revision's id is the last message's id. With quietBot
 * (decision 65) the current draft is one message set edited in place, the revision gets an id of its own, and the
 * thread gets one short line per revision, which later revisions by the same person within ten minutes update.
 */

export type RevisionMeta = {
    /** Who made it; null when the bot made it on its own (the first draft, trivial fixes). */
    readonly by: Snowflake | null;
    readonly source: RevisionSource;
    /** One line saying what changed; when absent, one is made from the sections that changed. */
    readonly summary?: string;
    /**
     * Where drafts are reposted: redraw the new draft as current after posting it, as the first draft always was.
     * Ignored where drafts are edited in place.
     */
    readonly redrawCurrent?: boolean;
};

/** Edits by the same person within this window update one line instead of posting another. */
export const REVISION_LINE_MERGE_MS = 10 * 60 * 1000;

/** The revision without the fields this module fills in. */
export type NewRevision = Omit<Revision, "id" | "messageIds" | "by" | "summary" | "source">;

/** Whether drafts are edited in place in this submission's archive. */
export function draftsInPlace(submission: Submission): boolean {
    return isFeatureOn(submission.getGuildHolder(), "quietBot");
}

/**
 * Saves the revision and shows it: makes it current when `setCurrent` (the panel and the draft then show it). Returns
 * the stored revision. Throws when the thread cannot be posted to.
 */
export async function postRevision(submission: Submission, draft: NewRevision, meta: RevisionMeta, setCurrent: boolean): Promise<Revision> {
    const channel = await submission.getSubmissionChannel();
    if (!channel || !channel.isSendable()) throw new Error("Cannot send messages in this submission channel.");
    const revisions = submission.getRevisionsManager();
    const parent = draft.parentRevision ? await revisions.getRevisionById(draft.parentRevision) : null;
    const summary = meta.summary ?? describeChange(parent?.records ?? null, draft.records);
    // Who made it and why are kept only where a feature shows them, so other archives' files keep their keys.
    const keepMeta = draftsInPlace(submission) || isFeatureOn(submission.getGuildHolder(), "panel");
    const revision: Revision = keepMeta
        ? { ...draft, id: "", messageIds: [], ...(meta.by ? { by: meta.by } : {}), summary, source: meta.source }
        : { ...draft, id: "", messageIds: [] };

    if (!draftsInPlace(submission)) {
        const messages = await RevisionEmbed.sendRevisionMessages(channel, submission, revision, setCurrent);
        revision.id = messages[messages.length - 1].id;
        revision.messageIds = messages.map(message => message.id);
        await revisions.createRevision(revision);
        if (setCurrent) await revisions.setCurrentRevision(revision.id, meta.redrawCurrent === true);
        runRevisionHooks(submission, revision, meta);
        return revision;
    }

    revision.id = SnowflakeUtil.generate().toString();
    if (setCurrent) {
        const currentRef = revisions.getCurrentRevision();
        const current = currentRef ? await revisions.getRevisionById(currentRef.id) : null;
        revision.messageIds = await showDraft(submission, revision, current?.messageIds ?? []);
    }
    await revisions.createRevision(revision);
    if (setCurrent) {
        await revisions.setCurrentRevision(revision.id, false);
        await writeRevisionLine(submission, revision, parent?.summary).catch(error => console.error("Failed to write the revision line:", error));
    }
    runRevisionHooks(submission, revision, meta);
    return revision;
}

/**
 * Shows the revision as the current draft in the given messages (the draft's existing ones), editing them in place.
 * A longer draft gets more messages after them; a shorter one deletes the ones it no longer needs. Returns the
 * messages it now occupies. Messages that cannot be fetched are replaced by new ones.
 */
export async function showDraft(submission: Submission, revision: Revision, messageIds: readonly Snowflake[]): Promise<Snowflake[]> {
    const channel = await submission.getSubmissionChannel();
    if (!channel || !channel.isSendable()) throw new Error("Cannot send messages in this submission channel.");
    const { embeds, row } = await RevisionEmbed.render(submission, revision, true);
    const existing: Message[] = [];
    for (const id of messageIds) {
        const message = await channel.messages.fetch(id).catch(() => null);
        if (message) existing.push(message);
    }
    const ids: Snowflake[] = [];
    for (let i = 0; i < embeds.length; i++) {
        const last = i === embeds.length - 1;
        const content = { embeds: [embeds[i]], components: last ? [row as never] : [] };
        const message = existing[i];
        if (message) {
            await message.edit(content);
            ids.push(message.id);
        } else {
            const sent = await Notifier.send("revision", channel, { ...content, flags: [MessageFlags.SuppressNotifications] });
            ids.push(sent.id);
        }
    }
    for (const extra of existing.slice(embeds.length)) {
        await extra.delete().catch(error => console.error("Failed to delete a draft message:", error));
    }
    return ids;
}

/** A rapid automatic correction belongs with the edit it corrects. The individual revisions remain in History. */
export function mergeRevisionLine(previous: RevisionLine, revision: Pick<Revision, "by" | "id" | "source" | "summary" | "parentRevision">,
    first: number, number: number, now: number, parentSummary?: string): RevisionLine | null {
    if (now - previous.at >= REVISION_LINE_MERGE_MS || first < 1 || previous.revisionIds.at(-1) !== revision.parentRevision) return null;
    const by = revision.by ?? null;
    const correction = by === null && previous.by !== null && revision.source === "trivial";
    if (previous.by !== by && !correction) return null;
    const includesFix = correction || previous.includesFix;
    const summary = correction ? parentSummary : revision.summary;
    return {
        ...previous, revisionIds: [...previous.revisionIds, revision.id], at: now, ...(includesFix ? { includesFix } : {}),
        text: revisionLineText(first, number, previous.by, summary ?? "", includesFix),
    };
}

/** One line per revision (decision 65). Update quick edits and their automatic corrections in place. */
async function writeRevisionLine(submission: Submission, revision: Revision, parentSummary?: string): Promise<void> {
    if (isThreadQuiet(submission)) return;
    const channel = await submission.getSubmissionChannel();
    if (!channel || !channel.isSendable()) return;
    const config = submission.getConfigManager();
    const number = revisionNumber(submission, revision.id);
    const previous = config.getConfig(SubmissionConfigs.REVISION_LINE);
    const now = Date.now();
    const merged = previous && mergeRevisionLine(previous, revision, revisionNumber(submission, previous.revisionIds[0]), number, now, parentSummary);
    if (merged) {
        const message = await channel.messages.fetch(merged.messageId).catch(() => null);
        if (message) {
            await message.edit({ content: merged.text, allowedMentions: { parse: [] } });
            config.setConfig(SubmissionConfigs.REVISION_LINE, merged);
            return;
        }
    }
    if (routeNotice(submission.getGuildHolder(), "revision", channel.id, isThreadQuiet(submission)) !== "post") return;
    const by = revision.by ?? null;
    const text = revisionLineText(number, number, by, revision.summary ?? "");
    const sent = await Notifier.send("revision", channel, { content: text, allowedMentions: { parse: [] }, flags: [MessageFlags.SuppressNotifications] });
    config.setConfig(SubmissionConfigs.REVISION_LINE, { messageId: sent.id, by, revisionIds: [revision.id], at: now, text });
}

/** Replaces a revision's summary (the agent's line, written after the revision was posted) and its line if shown. */
export async function updateRevisionSummary(submission: Submission, revisionId: Snowflake, summary: string): Promise<void> {
    const revisions = submission.getRevisionsManager();
    const revision = await revisions.getRevisionById(revisionId);
    if (!revision) return;
    revision.summary = summary;
    await revisions.updateRevision(revision);
    if (isThreadQuiet(submission)) return;
    const config = submission.getConfigManager();
    const line = config.getConfig(SubmissionConfigs.REVISION_LINE);
    if (!line || line.revisionIds[line.revisionIds.length - 1] !== revisionId) return;
    const channel = await submission.getSubmissionChannel();
    const message = channel ? await channel.messages.fetch(line.messageId).catch(() => null) : null;
    if (!message) return;
    const text = revisionLineText(revisionNumber(submission, line.revisionIds[0]), revisionNumber(submission, revisionId), line.by, summary, line.includesFix);
    await message.edit({ content: text, allowedMentions: { parse: [] } });
    config.setConfig(SubmissionConfigs.REVISION_LINE, { ...line, text });
}

/** The revision's number in the submission's history, from 1. */
export function revisionNumber(submission: Submission, revisionId: Snowflake): number {
    return submission.getRevisionsManager().getRevisionsList().findIndex(ref => ref.id === revisionId) + 1;
}

/** "rev 4 · <@alice> · clarified the input side", or "revs 3–5 · …" for merged edits. */
export function revisionLineText(first: number, last: number, by: Snowflake | null, summary: string, includesFix = false): string {
    const revs = first > 0 && first !== last ? `revs ${first}–${last}` : `rev ${last}`;
    const who = by ? `<@${by}>` : "LlamaBot";
    const what = summary.trim().replaceAll("\n", " ").slice(0, 200);
    return `-# ${revs} · ${who}${what ? ` · ${what}` : ""}${includesFix ? " · typo or formatting fixes by LlamaBot" : ""}`;
}

/** A one-line summary from the sections that changed, for when nobody wrote one. */
export function describeChange(before: SubmissionRecords | null, after: SubmissionRecords): string {
    if (before === null) return "first draft";
    const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
    const added: string[] = [];
    const removed: string[] = [];
    const edited: string[] = [];
    for (const key of keys) {
        const was = before[key];
        const is = after[key];
        if (was === undefined && is !== undefined) added.push(key);
        else if (was !== undefined && is === undefined) removed.push(key);
        else if (!sameRecord(was, is)) edited.push(key);
    }
    const parts: string[] = [];
    if (edited.length) parts.push(`edited ${names(edited)}`);
    if (added.length) parts.push(`added ${names(added)}`);
    if (removed.length) parts.push(`removed ${names(removed)}`);
    return parts.length ? parts.join("; ") : "no text changes";
}

function sameRecord(a: SubmissionRecord | undefined, b: SubmissionRecord | undefined): boolean {
    return JSON.stringify(a) === JSON.stringify(b);
}

function names(keys: string[]): string {
    const shown = keys.slice(0, 3).map(key => key.replaceAll("-", " "));
    return keys.length > 3 ? `${shown.join(", ")} and ${keys.length - 3} more` : shown.join(", ");
}
