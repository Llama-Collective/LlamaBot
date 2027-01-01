import { prepareReviewEdit } from "../review/ReviewChange.js";
import { randomUUID } from "node:crypto";
import { ChannelType, MessageFlags } from "discord.js";
import { isFeatureOn } from "../features/Features.js";
import type { GuildHolder } from "../GuildHolder.js";
import { Notifier } from "../notify/Notifier.js";
import { GuildConfigs } from "../config/GuildConfigs.js";
import { markBoardDirty } from "../review/BoardMessage.js";
import { RevisionType } from "../submissions/Revision.js";
import { SubmissionConfigs } from "../submissions/SubmissionConfigs.js";
import { SubmissionStatus } from "../submissions/SubmissionStatus.js";
import type { Submission } from "../submissions/Submission.js";
import { HEALTH, healthQueue } from "./ArchiveHealth.js";
import { tidyKey, type Tidy } from "./HealthRules.js";
import { entryVersionRange, type VersionRange } from "./VersionRange.js";

export const BATCH_SIZE = 5;
export type TidyChoice = "apply" | "dismiss" | "pending" | { version: VersionRange };
export const applying = (choice: TidyChoice) => choice === "apply" || typeof choice === "object";
export type TidyProgress = { completed: number; failed: number } & (
    { stage: "waiting" | "saving" } | { stage: "apply" | "dismiss"; item: Tidy }
);
const STALE = "The entry changed. Refresh archive health before deciding.";
export const LIST_CHANGED = "The list changed. Nothing was saved.";

/** A scan can refresh unrelated issues. Match the complete suggestion, including the post revision,
 * the wording of dictionary proposals and the order shown to the editor. */
export function sameSuggestions(rows: readonly string[], pending: readonly Tidy[]) {
    return rows.length === pending.length && pending.every((item, i) => JSON.stringify(item) === rows[i]);
}

async function proposeTerm(holder: GuildHolder, change: Extract<Tidy, { kind: "dictionary" }>): Promise<void> {
    const manager = holder.getDictionaryManager();
    const known = (await manager.listEntries()).some(entry => entry.terms.some(term => term.toLowerCase() === change.term.toLowerCase()));
    if (known) throw new Error("This term is already in the dictionary or under review.");
    const forumId = holder.getConfigManager().getConfig(GuildConfigs.DICTIONARY_CHANNEL_ID);
    const forum = forumId ? await holder.getGuild().channels.fetch(forumId) : null;
    if (!forum || forum.type !== ChannelType.GuildForum) throw new Error("Configure a dictionary forum first.");
    const thread = await Notifier.forumPost("dictionary", forum, {
        name: change.term,
        message: { content: change.definition, allowedMentions: { parse: [] }, flags: [MessageFlags.SuppressNotifications] },
    });
    await manager.ensureEntryForThread(thread);
}

/** A section rename must preserve section order, the value itself and any custom Markdown style. */
export function renameField<T>(values: Record<string, T>, from: string, to: string): Record<string, T> {
    if (Object.hasOwn(values, to)) throw new Error(STALE);
    return Object.fromEntries(Object.entries(values).map(([key, value]) => [key === from ? to : key, value]));
}

async function editDraft(holder: GuildHolder, change: Extract<Tidy, { kind: "section" | "tag" }>, submission: Submission, editor: string) {
    const config = submission.getConfigManager();
    const current = submission.getRevisionsManager().getCurrentRevision();
    const revision = current && await submission.getRevisionsManager().getRevisionById(current.id);
    const data = (await holder.getRepositoryManager().findEntryBySubmissionId(change.entryId))?.entry.getData();
    if (!data || data.updatedAt !== change.updatedAt || data.code !== change.code || !revision
        || !isFeatureOn(holder, "archiveHealth") || config.getConfig(SubmissionConfigs.STATUS) !== SubmissionStatus.ACCEPTED) throw new Error(STALE);
    if (change.kind === "tag") {
        const forumId = config.getConfig(SubmissionConfigs.ARCHIVE_CHANNEL_ID);
        const channel = await holder.getGuild().channels.fetch(forumId);
        const tag = channel?.type === ChannelType.GuildForum && channel.availableTags.find(item => item.name === change.to);
        const tags = config.getConfig(SubmissionConfigs.TAGS) ?? [];
        if (!tag || !tags.some(item => item.name === change.from)) throw new Error(STALE);
        const next = tags.filter(item => item.name !== change.from);
        if (!next.some(item => item.id === tag.id)) next.push({ name: tag.name, id: tag.id });
        const save = prepareReviewEdit(submission, editor, "Tags");
        config.setConfig(SubmissionConfigs.TAGS, next);
        await save();
    } else {
        if (!Object.hasOwn(holder.getSchema().properties ?? {}, change.to) || !Object.hasOwn(revision.records, change.from)
            || JSON.stringify(revision.records[change.from]) !== JSON.stringify(data.records[change.from])) throw new Error(STALE);
        const records = renameField(revision.records, change.from, change.to);
        const styles = renameField(revision.styles, change.from, change.to);
        const { tagReferencesInSubmissionRecords } = await import("../utils/ReferenceUtils.js");
        const references = await tagReferencesInSubmissionRecords(records, revision.references, holder, submission.getId());
        const { saveDraft } = await import("../submissions/RevisionPosting.js");
        await saveDraft(submission, {
            type: RevisionType.Manual, parentRevision: revision.id, timestamp: Date.now(), records, styles, references,
        }, { by: editor, source: "manual", summary: `renamed ${change.from} to ${change.to}` });
    }
    await submission.save();
    await submission.statusUpdated();
}

async function applyChange(holder: GuildHolder, change: Tidy, editor: string, override?: VersionRange) {
    if (change.kind === "dictionary") return proposeTerm(holder, change);
    const repo = holder.getRepositoryManager();
    if (change.kind === "version") {
        return repo.withRepoLock(async () => {
            const found = await repo.findEntryBySubmissionId(change.entryId);
            const data = found?.entry.getData();
            if (!data || !found || data.code !== change.code || data.updatedAt !== change.updatedAt || data.versionRange?.source === "manual" ||
                JSON.stringify(entryVersionRange(data.records)) !== JSON.stringify(change.range)) throw new Error(STALE);
            data.versionRange = override ?? change.range;
            await found.entry.savePrivate();
            await repo.commitAndPush(`${change.code}: ${override ? "correct the Minecraft version filter" : "index the stated version range"}`, found.entry.getDataPath());
        });
    }
    const submission = await holder.getSubmissionsManager().getSubmission(change.entryId);
    if (!submission) throw new Error("The submission is no longer available.");
    return submission.run(() => editDraft(holder, change, submission, editor));
}

/** Save every selected row in a single queue turn, validating the whole scan before starting. */
export async function decideTidiness(
    holder: GuildHolder, editor: string, scan: string,
    choices: readonly TidyChoice[], progress?: (step: TidyProgress) => void, preview?: readonly string[],
): Promise<string> {
    const queue = healthQueue(holder);
    if (queue.inFlight) progress?.({ stage: "waiting", completed: 0, failed: 0 });
    return queue.run(async () => {
        const state = holder.getBotState();
        const snapshot = state.getConfig(HEALTH);
        if (!isFeatureOn(holder, "archiveHealth") || !snapshot ||
            (snapshot.scan !== scan && (!preview || !sameSuggestions(preview, snapshot.pending)))) return LIST_CHANGED;
        if (choices.length !== snapshot.pending.length || snapshot.pending.some((item, i) => {
            const choice = choices[i];
            return typeof choice === "object" ? item.kind !== "version" || choice?.version?.source !== "manual"
                : !["apply", "dismiss", "pending"].includes(choice);
        })) return "Invalid choices. Nothing was saved.";
        const done = new Set<string>();
        const failures: string[] = [];
        let applied = 0, dismissed = 0;
        const counts = () => ({ completed: applied + dismissed + failures.length, failed: failures.length });
        for (const [index, item] of snapshot.pending.entries()) {
            const choice = choices[index];
            if (choice === "pending") continue;
            if (!isFeatureOn(holder, "archiveHealth")) break;
            progress?.({ stage: choice === "dismiss" ? "dismiss" : "apply", item, ...counts() });
            try {
                if (applying(choice)) {
                    await applyChange(holder, item, editor, typeof choice === "object" ? choice.version : undefined);
                    applied++;
                } else dismissed++;
                done.add(tidyKey(item));
            } catch (error) {
                console.error(`Could not apply archive cleanup for ${item.code}:`, error instanceof Error ? error.message : "unknown error");
                failures.push(item.kind === "dictionary" ? item.term : item.code);
            }
        }
        if (done.size) {
            progress?.({ stage: "saving", ...counts() });
            state.setConfig(HEALTH, {
                ...snapshot, scan: randomUUID(), pending: snapshot.pending.filter(change => !done.has(tidyKey(change))),
                decided: [...new Set([...snapshot.decided, ...done])],
            });
            await state.saveConfig();
            markBoardDirty(holder);
        }
        const outcome = [applied && `Applied ${applied}`, dismissed && `Dismissed ${dismissed}`].filter(Boolean).join(" · ") || "Nothing saved";
        return failures.length ? `${outcome}. Still pending — ${failures.join(", ")}. Check the current entry and refresh the list.` : outcome + ".";
    });
}
