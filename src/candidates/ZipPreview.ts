import fs from "node:fs/promises";
import type { Message } from "discord.js";
import { onFreshSubmission } from "../agent/PendingStore.js";
import { isFeatureOn } from "../features/Features.js";
import { AttachmentSource, type Attachment } from "../submissions/Attachment.js";
import type { Submission } from "../submissions/Submission.js";
import { SubmissionConfigs } from "../submissions/SubmissionConfigs.js";
import { onSubmissionStarted } from "../submissions/SubmissionHooks.js";
import { privateDirectory, safeJoinPath } from "../utils/SafePath.js";
import { WorkQueue } from "../utils/WorkQueue.js";
import { analyzeZip } from "../utils/attachments/AttachmentAnalysis.js";
import { DISCORD_ATTACHMENT_REGEX, isAttachmentZip } from "../utils/attachments/AttachmentKinds.js";
import { getAttachmentsFromMessage } from "../utils/attachments/AttachmentSources.js";
import { downloadToFile } from "../utils/attachments/Download.js";
import { candidateId, guessRelation, parseCandidateId, postFileKind, zipSummary } from "./CandidateRules.js";

// Background previews are best effort. Normal selection always goes through full attachment processing.
const MAX_PREVIEW_BYTES = 32 * 1024 * 1024;
const queue = new WorkQueue();
const starterProbes = new WeakMap<Submission, Promise<void>>();

/** Inspect only actual, non-spoiler uploads in this message. Never visit a URL written in the discussion. */
export function previewableZips(message: Message): Attachment[] {
    if (![...message.attachments.values()].some(isAttachmentZip)) return [];
    return getAttachmentsFromMessage(message).filter(file => {
        const upload = message.attachments.get(file.id);
        if (file.source !== AttachmentSource.MessageAttachment || !upload || upload.spoiler || /^SPOILER_/i.test(upload.name) ||
            upload.url !== file.url || !isAttachmentZip(file) || !DISCORD_ATTACHMENT_REGEX.test(file.url)) return false;
        if (!Number.isSafeInteger(upload.size) || upload.size <= 0 || upload.size > MAX_PREVIEW_BYTES) return false;
        return URL.parse(file.url)?.pathname.startsWith(`/attachments/${message.channelId}/${file.id}/`) === true;
    });
}

async function inspect(submission: Submission, file: Attachment) {
    const folder = await privateDirectory(submission.getGuildHolder().getGuildFolder(), "zip-preview-");
    try {
        const path = safeJoinPath(folder, "upload.zip");
        await downloadToFile(file.url, path, file.size, { followRedirect: false, retry: { limit: 0 }, signal: AbortSignal.timeout(25_000) });
        await analyzeZip(file, path, true);
    } finally {
        await fs.rm(folder, { recursive: true, force: true });
    }
}

/** Merge only current, undecided previews into the live submission. No file is adopted by previewing it. */
export function recordZipPreview(submission: Submission, messageId: string, files: readonly Attachment[]): boolean {
    const config = submission.getConfigManager();
    const selected = config.getConfig(SubmissionConfigs.ATTACHMENTS);
    if (messageId === submission.getId()) {
        if (selected !== null) return false;
        const entries = files.filter(file => file.creaSessions?.length || file.wdl).map(file =>
            [file.id, { name: file.name, summary: zipSummary(file) }] as const);
        if (!entries.length) return false;
        config.setConfig(SubmissionConfigs.STARTER_ZIPS, Object.fromEntries(entries));
        return true;
    }
    const previews = new Map(files.map(file => [candidateId(messageId, file.id), file]));
    let changed = false;
    const candidates = config.getConfig(SubmissionConfigs.CANDIDATES).map(candidate => {
        const file = previews.get(candidate.id);
        if (!file || candidate.state !== "open" || selected?.some(current => current.id === file.id)) return candidate;
        const kind = postFileKind(file);
        const relation = guessRelation(candidate.fromEditor, kind, file.name, selected ?? []);
        changed = true;
        return { ...candidate, name: file.name, kind, summary: zipSummary(file), relation };
    });
    if (changed) config.setConfig(SubmissionConfigs.CANDIDATES, candidates);
    return changed;
}

export function zipPreviews(submission: Submission): Map<string, { name: string; summary: string }> {
    const config = submission.getConfigManager();
    const entries = new Map(Object.entries(config.getConfig(SubmissionConfigs.STARTER_ZIPS)));
    for (const file of config.getConfig(SubmissionConfigs.CANDIDATES)) {
        const ids = parseCandidateId(file.id);
        if (ids && file.summary && file.state === "open" && isAttachmentZip(file)) entries.set(ids.attachmentId, { name: file.name, summary: file.summary });
    }
    return entries;
}

/** Never hold up the message handler or a Discord interaction while downloading. One bounded probe at a time. */
export function scheduleZipPreview(submission: Submission, message: Message): void {
    if (!isFeatureOn(submission.getGuildHolder(), "fileCandidates") || queue.inFlight >= 12) return;
    const files = previewableZips(message);
    if (!files.length) return;
    const id = message.id;
    const probe = queue.run(async () => {
        let remaining = MAX_PREVIEW_BYTES;
        const inspected: Attachment[] = [];
        for (const file of files) {
            if (!file.size || file.size > remaining || !isFeatureOn(submission.getGuildHolder(), "fileCandidates")) continue;
            remaining -= file.size;
            try {
                await inspect(submission, file);
                inspected.push(file);
            } catch { /* A removed file or expired URL can still be checked later with Compare. */ }
        }
        if (!inspected.length) return;
        await onFreshSubmission(submission, async fresh => {
            if (!isFeatureOn(fresh.getGuildHolder(), "fileCandidates") || !recordZipPreview(fresh, id, inspected)) return;
            await fresh.save();
            await fresh.statusUpdated();
        });
    }).catch(() => console.warn(`ZIP preview unavailable for submission ${submission.getId()}`));
    if (id === submission.getId()) {
        starterProbes.set(submission, probe);
        void probe.finally(() => {
            if (starterProbes.get(submission) === probe) starterProbes.delete(submission);
        });
    }
}

/** Only for background work outside the submission queue. Reuse the existing inspection, never fetch a file twice. */
export async function starterZipInfo(submission: Submission) {
    if (!isFeatureOn(submission.getGuildHolder(), "fileCandidates")) return {};
    const probe = starterProbes.get(submission);
    if (probe) {
        let timeout: NodeJS.Timeout | undefined;
        try {
            await Promise.race([probe, new Promise<void>(resolve => { timeout = setTimeout(resolve, 8_000); })]);
        } finally {
            clearTimeout(timeout);
        }
    }
    return submission.getConfigManager().getConfig(SubmissionConfigs.STARTER_ZIPS);
}

onSubmissionStarted("zip-preview", async submission => {
    if (!isFeatureOn(submission.getGuildHolder(), "fileCandidates")) return;
    const thread = await submission.getSubmissionChannel(true);
    const message = await thread?.fetchStarterMessage().catch(() => null);
    if (message) scheduleZipPreview(submission, message);
});
