import type { GuildMember, Message } from "discord.js";
import { isFeatureOn } from "../features/Features.js";
import { memberCanEditSubmission } from "../permissions/Permissions.js";
import { AttachmentSource, type BaseAttachment } from "../submissions/Attachment.js";
import type { Submission } from "../submissions/Submission.js";
import { SubmissionConfigs } from "../submissions/SubmissionConfigs.js";
import { onSubmissionMessage } from "../submissions/SubmissionHooks.js";
import type { Candidate } from "../submissions/SubmissionState.js";
import { filterAttachments } from "../utils/attachments/AttachmentKinds.js";
import { getAttachmentsFromMessage } from "../utils/attachments/AttachmentSources.js";
import { candidateId, candidateKind, cutText, goesToImages, guessRelation, type PostFile } from "./CandidateRules.js";
import { scheduleZipPreview } from "./ZipPreview.js";
import { askAboutUpload } from "./UploadPrompt.js";

/**
 * Only the live message hook asks the user about a new batch. Looking an older message up stays silent.
 * A ZIP gets a bounded background preview.
 * Adopting a candidate fetches its message again for a fresh file link.
 */

/** How much of the message a candidate keeps as its note. */
export const CANDIDATE_NOTE_LENGTH = 300;

/** The files a message carries as attachments (uploaded or forwarded), not links in its text. */
export function messageFiles(message: Message): BaseAttachment[] {
    const found = getAttachmentsFromMessage(message, []).filter(file => file.source === AttachmentSource.MessageAttachment);
    return filterAttachments(found);
}

/** The post's files a candidate of this kind is compared with. */
export function postFilesFor(submission: Submission, images: boolean): PostFile[] {
    const config = submission.getConfigManager();
    return (images ? config.getConfig(SubmissionConfigs.IMAGES) : config.getConfig(SubmissionConfigs.ATTACHMENTS)) ?? [];
}

async function memberOf(message: Message): Promise<GuildMember | null> {
    if (message.member) return message.member;
    if (!message.guild) return null;
    return message.guild.members.fetch(message.author.id).catch(() => null);
}

/**
 * Records the message's files as candidates, each once, and gives the message's candidates (new and already known).
 * Files the post already uses are not candidates. Saves and redraws the panel when anything was added.
 */
export async function captureMessage(submission: Submission, message: Message): Promise<Candidate[]> {
    const files = messageFiles(message);
    if (files.length === 0) return [];
    const config = submission.getConfigManager();
    const member = await memberOf(message);
    const known = config.getConfig(SubmissionConfigs.CANDIDATES) ?? [];
    const inPost = new Set([...postFilesFor(submission, true), ...postFilesFor(submission, false)].map(file => file.id));

    const threadOwnerId = message.channel.isThread() ? message.channel.ownerId : null;
    const fromEditor = member !== null && memberCanEditSubmission(member, submission, threadOwnerId);
    const authorName = member?.displayName || message.author.displayName || message.author.username;
    const note = cutText(message.content ?? "", CANDIDATE_NOTE_LENGTH);

    const added: Candidate[] = [];
    const ofMessage: Candidate[] = [];
    for (const file of files) {
        const id = candidateId(message.id, file.id);
        const existing = known.find(candidate => candidate.id === id);
        if (existing) {
            ofMessage.push(existing);
            continue;
        }
        if (inPost.has(file.id)) continue;
        const kind = candidateKind(file.name, file.contentType);
        const candidate: Candidate = {
            id,
            messageId: message.id,
            authorId: message.author.id,
            authorName,
            at: message.createdTimestamp,
            name: file.name,
            url: file.url,
            contentType: file.contentType,
            kind,
            fromEditor,
            note,
            relation: guessRelation(fromEditor, kind, file.name, postFilesFor(submission, goesToImages(kind))),
            state: "open",
        };
        if (typeof file.size === "number") candidate.size = file.size;
        added.push(candidate);
        ofMessage.push(candidate);
    }
    if (added.length > 0) {
        config.setConfig(SubmissionConfigs.CANDIDATES, [...known, ...added]);
        await submission.save();
        if (added.some(file => file.kind === "zip")) scheduleZipPreview(submission, message);
        await submission.statusUpdated().catch(error => console.error("Failed to redraw the panel after capturing files:", error));
    }
    return ofMessage;
}

onSubmissionMessage("fileCandidates", async (submission, message) => {
    if (!isFeatureOn(submission.getGuildHolder(), "fileCandidates")) return;
    if (message.author.bot || message.system || message.webhookId || message.id === submission.getId() ||
        message.channelId !== submission.getId() || message.guildId !== submission.getGuildHolder().getGuildId()) return;
    if (submission.getConfigManager().getConfig(SubmissionConfigs.CANDIDATES).some(file => file.messageId === message.id)) return;
    const batch = await captureMessage(submission, message);
    if (batch.length) await askAboutUpload(submission, message);
});
