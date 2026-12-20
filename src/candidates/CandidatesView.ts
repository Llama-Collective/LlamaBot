import { prepareReviewEdit } from "../review/ReviewChange.js";
import fs from "fs/promises";
import { ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags, StringSelectMenuBuilder, StringSelectMenuOptionBuilder, type ButtonInteraction, type MessageActionRowComponentBuilder, type RepliableInteraction, type StringSelectMenuInteraction } from "discord.js";
import { button, buttons, canIllustrate, count, page, replacePage, sendPrivatePage, type Page } from "../ui/Design.js";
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
import { choiceMenu, optionText } from "../components/menus/PickerPages.js";
import { recordZipPreview } from "./ZipPreview.js";
import { reconcileUploadPrompts } from "./UploadPrompt.js";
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

type CandidateInteraction = ButtonInteraction | StringSelectMenuInteraction;

function candidates(submission: Submission): Candidate[] {
    return submission.getConfigManager().getConfig(SubmissionConfigs.CANDIDATES) ?? [];
}

async function saveCandidate(submission: Submission, candidate: Candidate, save = () => submission.save()): Promise<void> {
    const list = candidates(submission).map(existing => existing.id === candidate.id ? candidate : existing);
    submission.getConfigManager().setConfig(SubmissionConfigs.CANDIDATES, list);
    await save();
    // A missing pinned checklist should never leave a finished question in the discussion.
    if (candidate.promptId) {
        const thread = await submission.getSubmissionChannel(true);
        if (thread) await reconcileUploadPrompts(submission,thread);
    }
}

function findCandidate(submission: Submission, id: string): Candidate | null {
    return candidates(submission).find(candidate => candidate.id === id) ?? null;
}

function actionRow(candidate: Candidate, targets: readonly {id:string}[], where: CandidatesWhere, compared = false): Row {
    const row: Row = new ActionRowBuilder<MessageActionRowComponentBuilder>();
    if (targets.length > 0) {
        row.addComponents(button(CandidateIds.replace.write({ where, candidateId: candidate.id, target: targets.length === 1 ? targets[0].id : "" }),
            targets.length === 1 ? "Replace" : "Replace…", ButtonStyle.Primary));
    }
    row.addComponents(new ButtonBuilder()
        .setCustomId(CandidateIds.add.write({ where, candidateId: candidate.id }))
        .setLabel(targets.length > 0 ? "Add" : "Add to post")
        .setStyle(targets.length > 0 ? ButtonStyle.Secondary : ButtonStyle.Primary));
    if (!compared && (candidate.kind === "schematic" || isAttachmentZip(candidate))) {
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
export function candidatesView(submission: Submission, where: CandidatesWhere, mayEdit: boolean, notice?: string): Page {
    const all = candidates(submission);
    const fromThread = "page" in where;
    const list = openCandidates(all).filter(c => fromThread || c.messageId === where.messageId);
    const pages = Math.max(1, Math.ceil(list.length / CANDIDATES_PAGE_SIZE));
    const index = Math.max(0, Math.min(fromThread ? where.page : where.offset ?? 0, pages - 1));
    const position = (n: number): CandidatesWhere => fromThread ? {page:n} : {messageId:where.messageId, offset:n};
    const start = index * CANDIDATES_PAGE_SIZE;
    const shown = list.slice(start, start + CANDIDATES_PAGE_SIZE);
    const nav = [];
    if (index > 0) nav.push(button(CandidateIds.page.write(position(index - 1)), "Previous"));
    if (shown.some(candidate=>candidate.kind==="zip" && !candidate.summary))
        nav.push(button(CandidateIds.page.write(position(index)), "Refresh ZIP details"));
    if (index + 1 < pages) nav.push(button(CandidateIds.page.write(position(index + 1)), "Next"));
    const title = list.length ? `${count(list.length, "file")} to review` : fromThread ? "No files waiting" : "Upload reviewed";
    return {
        title, description: notice, tone: shown.length ? "teal" : "muted",
        pose: shown.length ? "uploads" : undefined,
        sections: shown.map(candidate => {
            const edit = mayEdit && candidate.state === "open";
            const targets = edit ? replaceTargets(candidate.kind, candidate.name, postFilesFor(submission, goesToImages(candidate.kind))) : [];
            const meta = [fromThread && escapeDiscordString(candidate.authorName), candidate.fromEditor ? "" : "Suggestion",
                fromThread && `<t:${Math.floor(candidate.at / 1000)}:R>`, candidate.size && formatSize(candidate.size)].filter(Boolean).join("  ·  ");
            const replace = targets.length === 1 ? `Can replace **${escapeDiscordString(truncateStringWithEllipsis(targets[0].name, 80))}**` :
                candidate.relation === "update" ? "Likely an update" : "";
            return {
                label: escapeDiscordString(truncateStringWithEllipsis(candidate.name, 105)), divide: true,
                text: [candidate.summary ? truncateStringWithEllipsis(candidate.summary, 160) :
                    candidate.kind==="zip" ? "Use Compare to check the contents." : "", replace,
                    fromThread && candidate.note && escapeDiscordString(truncateStringWithEllipsis(candidate.note, 100)), meta && `-# ${meta}`].filter(Boolean).join("\n"),
                controls: edit ? actionRow(candidate, targets, position(index)) : undefined,
            };
        }),
        footer: [pages>1 && `Page ${index+1} of ${pages}`,
            !mayEdit && shown.length && "Only authors, endorsers and staff can add files."].filter(Boolean).join("  ·  "),
        controls: nav.length ? [buttons(...nav)] : [],
    };
}

/** The files posted in the thread, each with Adopt (Replace by default, Add), Compare and Dismiss, ephemeral. */
export async function showCandidates(interaction: RepliableInteraction, submission: Submission): Promise<void> {
    const view = candidatesView(submission, { page: 0 }, canEditSubmission(interaction, submission));
    await sendPrivatePage(interaction, view);
}

/** One message's files (the LlamaBot… menu's Use in post), ephemeral. */
export async function showMessageCandidates(interaction: RepliableInteraction, submission: Submission, messageId: string, notice?: string): Promise<void> {
    const view = candidatesView(submission, { messageId }, canEditSubmission(interaction, submission), notice);
    await sendPrivatePage(interaction, view);
}

/** Redraws the list in the message the person pressed in. */
export async function redraw(interaction: CandidateInteraction, submission: Submission, where: CandidatesWhere, notice?: string): Promise<void> {
    const view = candidatesView(submission, where, canEditSubmission(interaction, submission), notice);
    const message = replacePage(await page(view, canIllustrate(interaction.appPermissions), interaction), interaction.message);
    if (interaction.deferred || interaction.replied) await interaction.editReply(message);
    else await interaction.update(message);
}

/** The candidate pressed on, if it is still open; otherwise the list is redrawn with why. */
async function openCandidate(interaction: CandidateInteraction, submission: Submission, where: CandidatesWhere, id: string): Promise<Candidate | null> {
    const candidate = findCandidate(submission, id);
    if (!candidate || ("messageId" in where && where.messageId !== candidate.messageId)) {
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
export async function replaceCandidate(interaction: CandidateInteraction, submission: Submission, where: CandidatesWhere, id: string, target: string, requested=0): Promise<void> {
    const candidate = await openCandidate(interaction, submission, where, id);
    if (!candidate) return;
    if (target) {
        await adoptCandidate(interaction, submission, where, candidate, target);
        return;
    }
    const targets = replaceTargets(candidate.kind, candidate.name, postFilesFor(submission, goesToImages(candidate.kind)));
    if (targets.length === 0) {
        return redraw(interaction, submission, where, "There’s no longer a matching file to replace.");
    }
    const select = new StringSelectMenuBuilder()
        .setCustomId(CandidateIds.pick.write({ where, candidateId: candidate.id }))
        .setPlaceholder("File to replace");
    choiceMenu(select, targets, file=>new StringSelectMenuOptionBuilder().setLabel(optionText(file.name,"File")).setValue(file.id), requested);
    const back = new ButtonBuilder().setCustomId(CandidateIds.page.write(where)).setLabel("Back").setStyle(ButtonStyle.Secondary);
    await interaction.update(replacePage(await page({
        title: "Which file should this replace?", description: escapeDiscordString(candidate.name),
        controls: [new ActionRowBuilder<MessageActionRowComponentBuilder>().addComponents(select), buttons(back)],
    }), interaction.message));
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
    await interaction.editReply(replacePage(await page({title: "Adding file…", description: escapeDiscordString(candidate.name)}), interaction.message)).catch(() => { });

    const channel = await submission.getSubmissionChannel();
    const message = channel ? await channel.messages.fetch({ message: candidate.messageId, force: true }).catch(error => {
        if (error?.code === 10008) return null;
        return undefined;
    }) : undefined;
    if (message === undefined) return redraw(interaction, submission, where, "I couldn’t fetch this upload. Please try again.");
    const file = message ? messageFiles(message).find(found => found.id === ids.attachmentId) : undefined;
    if (!file) {
        await saveCandidate(submission, decided(candidate, "dismissed", interaction.user.id, Date.now()));
        await submission.statusUpdated().catch(error => console.error("Failed to redraw the panel:", error));
        await redraw(interaction, submission, where, `The message with ${escapeDiscordString(candidate.name)} was deleted, so the file is gone from the list.`);
        return;
    }

    const config = submission.getConfigManager();
    const before: (Attachment | Image)[] = (images ? config.getConfig(SubmissionConfigs.IMAGES) : config.getConfig(SubmissionConfigs.ATTACHMENTS)) ?? [];
    if (!replaceId && before.length >= (images ? 5 : 10)) {
        return redraw(interaction, submission, where, images
            ? "This post already has five images. Replace one or remove an image first."
            : "This post already has ten files. Replace one or remove a file first.");
    }
    if (findCandidate(submission, candidate.id)?.state !== "open" || ("messageId" in where && where.messageId !== candidate.messageId)) {
        return redraw(interaction, submission, where, "This file has already been reviewed.");
    }
    if (replaceId && !replaceTargets(candidate.kind, candidate.name, before).some(target => target.id === replaceId)) {
        return redraw(interaction, submission, where, "The file to replace has changed. Choose it again.");
    }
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

    const save = prepareReviewEdit(submission, interaction.user.id, images ? "Images" : "Files");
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
    await saveCandidate(submission, decided(confirmed, "adopted", interaction.user.id, Date.now(), result.replaced?.name), save);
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
    await interaction.deferUpdate();
    const current=findCandidate(submission,id);
    if(current?.state!=="open") return redraw(interaction,submission,where,"That file was already reviewed.");
    await saveCandidate(submission, decided(current, "dismissed", interaction.user.id, Date.now()));
    await submission.statusUpdated().catch(error => console.error("Failed to redraw the panel:", error));
    await redraw(interaction, submission, where, `Dismissed ${escapeDiscordString(candidate.name)}.`);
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
    const message = channel ? await channel.messages.fetch({ message: candidate.messageId, force: true }).catch(() => null) : null;
    const file = message ? messageFiles(message).find(found => found.id === ids.attachmentId) : undefined;
    if (!file) {
        await interaction.editReply("I couldn’t fetch this upload. Check that the message is still in the thread.");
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
    const latest=findCandidate(submission,id);
    const where={messageId:candidate.messageId};
    const decide=latest?.state==="open" && canEditSubmission(interaction,submission)
        ? actionRow(latest,current,where,true) : undefined;
    await interaction.editReply(await page({
        title: "Compare files",
        sections: [
            { label: "Posted in this thread", text: describeFile(posted) },
            { label: "In the draft", text: current.slice(0,5).map(describeFile).join("\n") || "No matching files", divide: true },
        ],
        controls:decide ? [decide] : [],
    }));
}

/** Whether the person may act on the list; answers them when not. */
export async function mayAct(interaction: RepliableInteraction, submission: Submission): Promise<boolean> {
    if (canEditSubmission(interaction, submission)) return true;
    await answerEphemeral(interaction, "Only the post's authors, endorsers and staff can use posted files.");
    return false;
}
