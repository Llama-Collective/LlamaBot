import { isDeepStrictEqual } from "node:util";
import type { StringSelectMenuInteraction } from "discord.js";
import type { Attachment, AttachmentAskDescriptionData, BaseAttachment } from "../../submissions/Attachment.js";
import type { Submission } from "../../submissions/Submission.js";
import { SubmissionConfigs as C } from "../../submissions/SubmissionConfigs.js";

export const staleSelection = "This selection changed or expired. Reopen the picker and choose again.";

export function selection(submission: Submission, images: boolean) {
    return submission.getConfigManager().getConfig(images ? C.IMAGES : C.ATTACHMENTS);
}

/** Every page includes all selected items as defaults. A stale submit would remove newer additions. */
export function matchesPicker(interaction: StringSelectMenuInteraction, selected: readonly BaseAttachment[] | null): boolean {
    const defaults = new Set(interaction.component.options.filter(item => item.default).map(item => item.value));
    const current = new Set(selected?.map(file => file.id));
    return defaults.size === current.size && [...current].every(id => defaults.has(id));
}

/** Edit independent copies. Clone both lists together so each question still refers to its proposed file. */
export function beginSelection(
    submission: Submission, areImages: boolean, toAsk: Attachment[], toSet: Attachment[],
    mode: AttachmentAskDescriptionData["mode"] = "choose",
) {
    const store = submission.getGuildHolder().getBot().getTempDataStore();
    const identifier = store.getNewId();
    const data: AttachmentAskDescriptionData = structuredClone({
        submissionId: submission.getId(), areImages, mode, previous: selection(submission, areImages), toAsk, toSet,
    });
    store.addEntry(identifier, data, 30 * 60 * 1000);
    return { identifier, nextAttachment: data.toAsk[0] };
}

export function currentSelectionTask(submission: Submission, images: boolean, taskId: string, fileId: string) {
    const entry = submission.getGuildHolder().getBot().getTempDataStore().getEntry(taskId);
    const task = entry?.data as AttachmentAskDescriptionData | undefined;
    if (!task || task.submissionId !== submission.getId() || task.areImages !== images ||
        task.toAsk?.[0]?.id !== fileId || !isDeepStrictEqual(task.previous, selection(submission, images))) return null;
    return structuredClone(task);
}

/** Advance only once Discord has displayed the next question or acknowledged the final answer. */
export function advanceSelection(submission: Submission, taskId: string, fileId: string, next: AttachmentAskDescriptionData) {
    const store = submission.getGuildHolder().getBot().getTempDataStore();
    const entry = store.getEntry(taskId);
    if (!entry || !currentSelectionTask(submission, next.areImages, taskId, fileId)) return false;
    if (next.toAsk.length) entry.data = next;
    else store.removeEntry(taskId);
    return true;
}
