import fs from "fs/promises";
import { ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags, StringSelectMenuBuilder, StringSelectMenuOptionBuilder, type ButtonInteraction, type MessageActionRowComponentBuilder, type RepliableInteraction, type StringSelectMenuInteraction } from "discord.js";
import { answerEphemeral } from "../interaction/Reply.js";
import { canEditSubmission } from "../permissions/Permissions.js";
import type { Attachment } from "../submissions/Attachment.js";
import type { Image } from "../submissions/Image.js";
import type { Submission } from "../submissions/Submission.js";
import { SubmissionConfigs } from "../submissions/SubmissionConfigs.js";
import type { Candidate } from "../submissions/SubmissionState.js";
import { processAttachments } from "../utils/attachments/AttachmentFiles.js";
import { getFileKey } from "../utils/attachments/FileNames.js";
import { safeJoinPath } from "../utils/SafePath.js";
import { escapeDiscordString, formatSize, truncateStringWithEllipsis } from "../utils/StringUtils.js";
import { messageFiles, postFilesFor } from "./CandidateCapture.js";
import { CandidateIds, type CandidatesWhere } from "./CandidateIds.js";
import { recordZipPreview } from "./ZipPreview.js";
import { isAttachmentZip } from "../utils/attachments/AttachmentKinds.js";
import { adoptIntoList, decided, goesToImages, openCandidates, parseCandidateId, postFileKind, replaceTargets, zipSummary } from "./CandidateRules.js";

/**
 * The posted-files list (plan §11.6.3, decision 70), always ephemeral: a page of up to four candidates, each with
 * Replace '<file>' (the default), Add, Compare (schematics) and Dismiss. Adopting sets the post's attachments or
 * images as the existing pickers do and redraws the panel; nothing is posted in the thread, and it is not a text
 * revision. Only people who may edit the post act on the list (canEditSubmission); others see it read-only.
 */

export const CANDIDATES_PAGE_SIZE = 4;

type Row = ActionRowBuilder<MessageActionRowComponentBuilder>;
export type CandidatesView = { content: string; components: Row[] };

type CandidateInteraction = ButtonInteraction | StringSelectMenuInteraction;

function candidates(submission: Submission): Candidate[] {
    return submission.getConfigManager().getConfig(SubmissionConfigs.CANDIDATES) ?? [];
}

function saveCandidate(submission: Submission, candidate: Candidate): void {
    const list = candidates(submission).map(existing => existing.id === candidate.id ? candidate : existing);
    submission.getConfigManager().setConfig(SubmissionConfigs.CANDIDATES, list);
}

function findCandidate(submission: Submission, id: string): Candidate | null {
    return candidates(submission).find(candidate => candidate.id === id) ?? null;
}

function quoted(name: string, max: number = 40): string {
    return `'${truncateStringWithEllipsis(name, max)}'`;
}

function describeCandidate(candidate: Candidate, number: number): string {
    const parts = [`**${number}.** ${escapeDiscordString(candidate.name)}`, `${escapeDiscordString(candidate.authorName)}${candidate.fromEditor ? "" : " (suggestion)"}`, `<t:${Math.floor(candidate.at / 1000)}:R>`];
    if (typeof candidate.size === "number") parts.push(formatSize(candidate.size));
    if (candidate.state !== "open") parts.push(candidate.state);
    const lines = [parts.join(" · ")];
    if (candidate.summary) lines.push(candidate.summary);
    if (candidate.relation === "update") lines.push("-# Likely an update of a file in the post");
    if (candidate.note) lines.push(`> ${escapeDiscordString(candidate.note)}`);
    return lines.join("\n");
}

function actionRow(submission: Submission, candidate: Candidate, number: number, where: CandidatesWhere): Row {
    const row: Row = new ActionRowBuilder<MessageActionRowComponentBuilder>();
    const targets = replaceTargets(candidate.kind, candidate.name, postFilesFor(submission, goesToImages(candidate.kind)));
    if (targets.length > 0) {
        const label = targets.length === 1 ? `${number} · Replace ${quoted(targets[0].name)}` : `${number} · Replace…`;
        row.addComponents(new ButtonBuilder()
            .setCustomId(CandidateIds.replace.write({ where, candidateId: candidate.id, target: targets.length === 1 ? targets[0].id : "" }))
            .setLabel(truncateStringWithEllipsis(label, 80))
            .setStyle(ButtonStyle.Primary));
    }
    row.addComponents(new ButtonBuilder()
        .setCustomId(CandidateIds.add.write({ where, candidateId: candidate.id }))
        .setLabel(targets.length > 0 ? "Add" : `${number} · Add to the post`)
        .setStyle(targets.length > 0 ? ButtonStyle.Secondary : ButtonStyle.Primary));
    if (candidate.kind === "schematic" || isAttachmentZip(candidate)) {
        row.addComponents(new ButtonBuilder()
            .setCustomId(CandidateIds.compare.write(candidate.id))
            .setLabel("Compare")
            .setStyle(ButtonStyle.Secondary));
    }
    row.addComponents(new ButtonBuilder()
        .setCustomId(CandidateIds.dismiss.write({ where, candidateId: candidate.id }))
        .setLabel("Dismiss")
        .setStyle(ButtonStyle.Secondary));
    return row;
}

/** One page of the list (or one message's files), with buttons for a person who may edit. */
export function candidatesView(submission: Submission, where: CandidatesWhere, mayEdit: boolean, notice?: string): CandidatesView {
    const all = candidates(submission);
    let shown: Candidate[];
    let header: string;
    let pageRow: Row | null = null;
    let first = 0;
    if ("page" in where) {
        const open = openCandidates(all);
        const pages = Math.max(1, Math.ceil(open.length / CANDIDATES_PAGE_SIZE));
        const page = Math.min(where.page, pages - 1);
        first = page * CANDIDATES_PAGE_SIZE;
        shown = open.slice(first, first + CANDIDATES_PAGE_SIZE);
        header = open.length === 0
            ? "No files posted in this thread are waiting."
            : `**Files posted in this thread** (${open.length} waiting${pages > 1 ? `, page ${page + 1} of ${pages}` : ""})`;
        if (pages > 1) {
            pageRow = new ActionRowBuilder<MessageActionRowComponentBuilder>().addComponents(
                new ButtonBuilder().setCustomId(CandidateIds.page.write({ page: Math.max(0, page - 1) })).setLabel("Previous").setStyle(ButtonStyle.Secondary).setDisabled(page === 0),
                new ButtonBuilder().setCustomId(CandidateIds.page.write({ page: page + 1 })).setLabel("Next").setStyle(ButtonStyle.Secondary).setDisabled(page >= pages - 1),
            );
        }
        where = { page };
    } else {
        const messageId = where.messageId;
        shown = all.filter(candidate => candidate.messageId === messageId).slice(0, CANDIDATES_PAGE_SIZE);
        header = shown.length === 0 ? "This message has no files the post can use." : "**Files in this message**";
    }

    const lines = [...(notice ? [notice, ""] : []), header, ...shown.map((candidate, index) => describeCandidate(candidate, first + index + 1))];
    const components: Row[] = [];
    if (mayEdit) {
        shown.forEach((candidate, index) => {
            if (candidate.state === "open") components.push(actionRow(submission, candidate, first + index + 1, where));
        });
    } else if (shown.some(candidate => candidate.state === "open")) {
        lines.push("", "-# Only the post's authors, endorsers and staff can use these files.");
    }
    if (pageRow) components.push(pageRow);
    return { content: truncateStringWithEllipsis(lines.join("\n"), 2000), components };
}

/** The files posted in the thread, each with Adopt (Replace by default, Add), Compare and Dismiss, ephemeral. */
export async function showCandidates(interaction: RepliableInteraction, submission: Submission): Promise<void> {
    const view = candidatesView(submission, { page: 0 }, canEditSubmission(interaction, submission));
    await answerEphemeral(interaction, view.content, { components: view.components });
}

/** One message's files (the LlamaBot… menu's Use in post), ephemeral. */
export async function showMessageCandidates(interaction: RepliableInteraction, submission: Submission, messageId: string, notice?: string): Promise<void> {
    const view = candidatesView(submission, { messageId }, canEditSubmission(interaction, submission), notice);
    await answerEphemeral(interaction, view.content, { components: view.components });
}

/** Redraws the list in the message the person pressed in. */
export async function redraw(interaction: CandidateInteraction, submission: Submission, where: CandidatesWhere, notice?: string): Promise<void> {
    const view = candidatesView(submission, where, canEditSubmission(interaction, submission), notice);
    const message = { content: view.content, components: view.components, allowedMentions: { parse: [] } };
    if (interaction.deferred || interaction.replied) await interaction.editReply(message);
    else await interaction.update(message);
}

/** The candidate pressed on, if it is still open; otherwise the list is redrawn with why. */
async function openCandidate(interaction: CandidateInteraction, submission: Submission, where: CandidatesWhere, id: string): Promise<Candidate | null> {
    const candidate = findCandidate(submission, id);
    if (!candidate) {
        await redraw(interaction, submission, where, "That file is no longer listed.");
        return null;
    }
    if (candidate.state !== "open") {
        await redraw(interaction, submission, where, `${escapeDiscordString(candidate.name)} was already ${candidate.state}.`);
        return null;
    }
    return candidate;
}

/** Replace: one target replaces at once; several show a select of which one. */
export async function replaceCandidate(interaction: CandidateInteraction, submission: Submission, where: CandidatesWhere, id: string, target: string): Promise<void> {
    const candidate = await openCandidate(interaction, submission, where, id);
    if (!candidate) return;
    if (target) {
        await adoptCandidate(interaction, submission, where, candidate, target);
        return;
    }
    const targets = replaceTargets(candidate.kind, candidate.name, postFilesFor(submission, goesToImages(candidate.kind))).slice(0, 25);
    if (targets.length === 0) {
        await adoptCandidate(interaction, submission, where, candidate, null);
        return;
    }
    const select = new StringSelectMenuBuilder()
        .setCustomId(CandidateIds.pick.write({ where, candidateId: candidate.id }))
        .setPlaceholder("File to replace")
        .addOptions(targets.map((file, index) => new StringSelectMenuOptionBuilder()
            .setLabel(truncateStringWithEllipsis(file.name, 100))
            .setValue(file.id)
            .setDefault(index === 0)));
    const back = new ButtonBuilder().setCustomId(CandidateIds.page.write(where)).setLabel("Back").setStyle(ButtonStyle.Secondary);
    await interaction.update({
        content: `Replace which file with ${escapeDiscordString(candidate.name)}?`,
        components: [
            new ActionRowBuilder<MessageActionRowComponentBuilder>().addComponents(select),
            new ActionRowBuilder<MessageActionRowComponentBuilder>().addComponents(back),
        ],
        allowedMentions: { parse: [] },
    });
}

/**
 * Adopts a candidate: fetches its message again (Discord's file links expire), builds the attachment or image as the
 * pickers do, puts it in the replaced file's place or at the end, processes the files, marks the candidate adopted
 * and redraws the panel. A failed download puts the post's files back as they were.
 */
export async function adoptCandidate(interaction: CandidateInteraction, submission: Submission, where: CandidatesWhere, candidate: Candidate, replaceId: string | null): Promise<void> {
    const images = goesToImages(candidate.kind);
    if (images ? submission.imagesProcessing : submission.attachmentsProcessing) {
        await answerEphemeral(interaction, `${images ? "Images" : "Attachments"} are being processed. Try again when they are done.`);
        return;
    }
    const ids = parseCandidateId(candidate.id);
    if (!ids) {
        await redraw(interaction, submission, where, "That file cannot be found.");
        return;
    }
    await interaction.deferUpdate();
    await interaction.editReply({ content: `Adding ${escapeDiscordString(candidate.name)} to the post…`, components: [] }).catch(() => { });

    const channel = await submission.getSubmissionChannel();
    const message = channel ? await channel.messages.fetch(candidate.messageId).catch(() => null) : null;
    const file = message ? messageFiles(message).find(found => found.id === ids.attachmentId) : undefined;
    if (!file) {
        saveCandidate(submission, decided(candidate, "dismissed", interaction.user.id, Date.now()));
        await submission.save();
        await submission.statusUpdated().catch(error => console.error("Failed to redraw the panel:", error));
        await redraw(interaction, submission, where, `The message with ${escapeDiscordString(candidate.name)} was deleted, so the file is gone from the list.`);
        return;
    }

    const config = submission.getConfigManager();
    const before: (Attachment | Image)[] = (images ? config.getConfig(SubmissionConfigs.IMAGES) : config.getConfig(SubmissionConfigs.ATTACHMENTS)) ?? [];
    if (replaceId && isAttachmentZip(file)) {
        const target = before.find(existing => existing.id === replaceId);
        if (!candidate.summary || candidate.kind === "zip" || !target || postFileKind(target) !== candidate.kind) {
            return redraw(interaction, submission, where, "Check the ZIP with Compare first, or add it as a separate file.");
        }
    }
    const result = adoptIntoList<Attachment | Image>(before, file, replaceId);
    if (!result) {
        const why = before.some(existing => existing.id === file.id)
            ? `${escapeDiscordString(candidate.name)} is in the post already.`
            : "The file to replace is no longer in the post.";
        await redraw(interaction, submission, where, why);
        return;
    }

    const failure = await setFiles(submission, images, result.list).catch((error: unknown) => error instanceof Error ? error.message : String(error));
    if (failure) {
        // Processing deleted the replaced file from disk; it is downloaded again with the list put back.
        const restored = before.map(existing => existing.id === result.replaced?.id ? { ...existing, path: undefined, hash: undefined } : existing);
        await setFiles(submission, images, restored).catch(error => console.error("Failed to restore the post's files:", error));
        await submission.save();
        await redraw(interaction, submission, where, `Could not use ${escapeDiscordString(candidate.name)}: ${failure}`);
        return;
    }

    const confirmed = isAttachmentZip(file) ? { ...candidate, name: file.name, kind: postFileKind(file), summary: zipSummary(file) } : candidate;
    saveCandidate(submission, decided(confirmed, "adopted", interaction.user.id, Date.now(), result.replaced?.name));
    await submission.save();
    await submission.statusUpdated().catch(error => console.error("Failed to redraw the panel:", error));
    submission.checkReview().catch(error => console.error("Failed to check the submission's review:", error));
    const done = result.replaced
        ? `Replaced ${escapeDiscordString(result.replaced.name)} with ${escapeDiscordString(file.name)}.`
        : `Added ${escapeDiscordString(file.name)} to the post.`;
    await redraw(interaction, submission, where, done);
}

/** Sets the post's images or attachments and processes them as the pickers do (worlds are optimized too). */
async function setFiles(submission: Submission, images: boolean, list: (Attachment | Image)[]): Promise<void> {
    const config = submission.getConfigManager();
    if (images) {
        config.setConfig(SubmissionConfigs.IMAGES, list as Image[]);
        await submission.processImages();
        return;
    }
    config.setConfig(SubmissionConfigs.ATTACHMENTS, list as Attachment[]);
    await submission.processAttachments();
    if (submission.shouldOptimizeAttachments()) await submission.optimizeAttachments();
}

/** Add: the candidate beside the post's files. */
export async function addCandidate(interaction: CandidateInteraction, submission: Submission, where: CandidatesWhere, id: string): Promise<void> {
    const candidate = await openCandidate(interaction, submission, where, id);
    if (candidate) await adoptCandidate(interaction, submission, where, candidate, null);
}

export async function dismissCandidate(interaction: CandidateInteraction, submission: Submission, where: CandidatesWhere, id: string): Promise<void> {
    const candidate = await openCandidate(interaction, submission, where, id);
    if (!candidate) return;
    saveCandidate(submission, decided(candidate, "dismissed", interaction.user.id, Date.now()));
    await submission.save();
    await redraw(interaction, submission, where, `Dismissed ${escapeDiscordString(candidate.name)}.`);
    await submission.statusUpdated().catch(error => console.error("Failed to redraw the panel:", error));
}

/** "name · MC 1.21.4 · 12x5x30 · 34.00 KB", as the bot reads schematics. */
function describeFile(file: Attachment): string {
    const parts = [escapeDiscordString(file.name)];
    const read = file.litematic ?? file.schematic;
    if (isAttachmentZip(file)) parts.push(zipSummary(file));
    else if (read?.error) parts.push(`could not be read: ${read.error}`);
    else if (read) {
        if (read.version) parts.push(`MC ${read.version}`);
        if (read.size) parts.push(read.size);
    } else parts.push("not read");
    if (typeof file.size === "number") parts.push(formatSize(file.size));
    return parts.join(" · ");
}

/**
 * Compare schematics and ZIPs: the candidate downloaded into the submission's temporary folder and read as the bot reads the
 * post's files, beside the post's files of its kind. The download is deleted afterwards.
 */
export async function compareCandidate(interaction: ButtonInteraction, submission: Submission, id: string): Promise<void> {
    const candidate = findCandidate(submission, id);
    const ids = parseCandidateId(id);
    if (!candidate || !ids) {
        await answerEphemeral(interaction, "That file is no longer listed.");
        return;
    }
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const channel = await submission.getSubmissionChannel();
    const message = channel ? await channel.messages.fetch(candidate.messageId).catch(() => null) : null;
    const file = message ? messageFiles(message).find(found => found.id === ids.attachmentId) : undefined;
    if (!file) {
        await interaction.editReply("The message with this file was deleted.");
        return;
    }
    const folder = safeJoinPath(submission.getTempFolder(), "candidates");
    const posted: Attachment = { ...file };
    // A file left by an earlier compare would not be downloaded again, nor read.
    await fs.rm(safeJoinPath(folder, getFileKey(posted)), { force: true }).catch(() => { });
    try {
        await processAttachments([posted], folder, submission.getGuildHolder().getBot(), false);
    } catch (error) {
        await interaction.editReply(`Could not read ${escapeDiscordString(file.name)}: ${error instanceof Error ? error.message : String(error)}`);
        return;
    } finally {
        if (posted.path) await fs.rm(safeJoinPath(folder, posted.path), { force: true }).catch(() => { });
    }
    if (isAttachmentZip(posted) && recordZipPreview(submission, candidate.messageId, [posted])) {
        await submission.save();
        await submission.statusUpdated();
    }
    const current = replaceTargets(postFileKind(posted), candidate.name, submission.getConfigManager().getConfig(SubmissionConfigs.ATTACHMENTS) ?? []);
    const lines = [
        `**Posted:** ${describeFile(posted)}`,
        current.length === 0 ? "**In the post:** no matching files" : `**In the post:**\n${current.slice(0, 5).map(found => `- ${describeFile(found)}`).join("\n")}`,
    ];
    await interaction.editReply({ content: truncateStringWithEllipsis(lines.join("\n"), 2000), allowedMentions: { parse: [] } });
}

/** Whether the person may act on the list; answers them when not. */
export async function mayAct(interaction: RepliableInteraction, submission: Submission): Promise<boolean> {
    if (canEditSubmission(interaction, submission)) return true;
    await answerEphemeral(interaction, "Only the post's authors, endorsers and staff can use posted files.");
    return false;
}
