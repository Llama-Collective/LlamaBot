import { checkText, CUSTOM_ID } from "../ui/DiscordLimits.js";
import type { Snowflake } from "discord.js";

/**
 * Custom ids of the bot's buttons, select menus and modals (plans/CREA_LLAMABOT_DEVICE_TESTING_2026-12-17.md §16.2,
 * R4). A custom id is `id|arg|arg…`: the first segment routes the interaction to its component, the rest are its
 * arguments. Messages already in Discord carry the ids they were sent with forever, so every codec writes exactly the
 * string the bot has always written and reads it back, together with any older format the bot still accepts.
 */
export const CUSTOM_ID_SEPARATOR = "|";

export interface CustomIdCodec<T> {
    /** The first segment, which routes an interaction to its component. */
    readonly id: string;
    /** The custom id for this value, as the bot has always written it. */
    write(value: T): string;
    /**
     * The value carried by the segments after the id (today's format, or an older one still on messages in Discord),
     * or null for a custom id this bot never wrote.
     */
    read(args: readonly string[]): T | null;
}

/** Splits a custom id into its routing id and its arguments. */
export function splitCustomId(customId: string): { id: string; args: string[] } {
    const [id, ...args] = customId.split(CUSTOM_ID_SEPARATOR);
    return { id, args };
}

/** A component with arguments (also used by the bot's own features, whose ids carry a prefix: plan §16.7). */
export function codec<T>(id: string, write: (value: T) => string[], read: (args: readonly string[]) => T | null): CustomIdCodec<T> {
    return {
        id, read,
        write(value) {
            const result = [id, ...write(value)].join(CUSTOM_ID_SEPARATOR);
            checkText(result, CUSTOM_ID, "The control identifier");
            return result;
        },
    };
}

/** A component whose custom id is its id alone. Segments after it are ignored, as they always were. */
export function bare(id: string): CustomIdCodec<void> {
    checkText(id, CUSTOM_ID, "The control identifier");
    return { id, write: () => id, read: () => undefined };
}

/** One required argument: an id written without it was never sent. */
export function one(id: string): CustomIdCodec<string> {
    return codec<string>(id, value => [value], args => args.length >= 1 ? args[0] : null);
}

/** `i` for images, `a` for other attachments. */
function kind(isImage: boolean): string {
    return isImage ? "i" : "a";
}

/** Which attachment of which list, and the description task it belongs to ("" when editing outside a task). */
export type AttachmentInfoArgs = { isImage: boolean; attachmentId: Snowflake; taskId: string };

const attachmentInfo = (id: string) => codec<AttachmentInfoArgs>(id,
    value => [kind(value.isImage), value.attachmentId, value.taskId],
    args => args.length >= 3 ? { isImage: args[0] === "i", attachmentId: args[1], taskId: args[2] } : null);

export type SkipDescriptionArgs = AttachmentInfoArgs & { all: boolean };

export type FixErrorsArgs = { revisionId: Snowflake; tempId: string };

/** `action` is "edit" or "remove"; for "remove", whether existing archive tags are deleted too. */
export type GlobalTagSelectArgs = { action: string; deleteTag: boolean };

/** `mode` is "add" or "edit"; an edit names the tag it started from. */
export type GlobalTagModalArgs = { mode: string; originalName?: string };

export const CustomIds = {
    // Buttons
    addAttachmentButton: bare("add-attachment-button"),
    addAuthorButton: bare("add-author-button"),
    addImageButton: bare("add-image-button"),
    backToCategoryButton: bare("back-to-category-button"),
    banUserButton: one("ban-user-button"),
    confirmAuthorsButton: bare("confirm-authors-button"),
    /** The author's key (getAuthorKey), or a compact identifier; a missing key matches no author. */
    editAuthorButton: codec<string>("edit-author-btn", key => [key], args => args[0] ?? ""),
    editAuthorsButton: bare("edit-authors-button"),
    /** The entry id; a missing one is answered "Dictionary entry not found." by the button. */
    editDictionaryEntryButton: codec<string>("dictionary-edit-button", entryId => [entryId], args => args[0] ?? ""),
    /** The fact id; a missing one is answered "Fact entry not found." by the button. */
    editFactButton: codec<string>("fact-edit-button", factId => [factId], args => args[0] ?? ""),
    /** Whether it edits the images (else the other attachments). */
    editInfoMultipleButton: codec<boolean>("edit-info-multiple-button", isImage => [kind(isImage)], args => args[0] === "i"),
    editSubmissionButton: bare("edit-submission-button"),
    fixErrorsButton: codec<FixErrorsArgs>("fix-errors-button",
        value => [value.revisionId, value.tempId],
        args => args.length >= 2 ? { revisionId: args[0], tempId: args[1] } : null),
    liftTimeoutButton: one("lift-timeout-button"),
    makeRevisionCurrentButton: bare("make-revision-current"),
    moveConvoCancelButton: bare("mv-cancel-button"),
    moveConvoConfirmButton: bare("mv-confirm-button"),
    notABotButton: one("not-a-bot-button"),
    publishButton: bare("publish-button"),
    /** Whether it refreshes the images list (else the attachments list). */
    refreshListButton: codec<boolean>("refresh-list-button", isImages => [isImages ? "y" : "n"], args => args[0] === "y"),
    setArchiveChannelButton: bare("set-archive-channel-button"),
    setAttachmentsButton: bare("set-attachments-button"),
    setImagesButton: bare("set-images-button"),
    renameButton: bare("rename-button"),
    /** Whether the authors are already set. Panels sent before 2025-12-28 carry the bare id: not set. */
    setAuthorsButton: codec<boolean>("set-authors-button", isSet => [isSet ? "set" : "unset"], args => args[0] === "set"),
    setDescriptionButton: attachmentInfo("set-desc-btn"),
    setTagsButton: bare("set-tags-button"),
    skipAttachmentsButton: bare("skip-attachments-button"),
    /** Skip one attachment or all. Buttons sent before 2026-01-24 have no last segment: skip one. */
    skipDescriptionButton: codec<SkipDescriptionArgs>("skip-desc-btn",
        value => [kind(value.isImage), value.attachmentId, value.taskId, value.all ? "1" : "0"],
        args => args.length >= 3 ? { isImage: args[0] === "i", attachmentId: args[1], taskId: args[2], all: args[3] === "1" } : null),
    skipImagesButton: bare("skip-images-button"),
    testWithCreaButton: bare("test-with-crea-button"),

    // Select menus
    /**
     * Menus sent before 2026-01-26 carry a third segment that is neither "delete" nor "keep" (or none): those delete,
     * as they did then. A missing action is answered "Unknown action for this menu." by the menu.
     */
    globalTagSelectMenu: codec<GlobalTagSelectArgs>("global-tag-select",
        value => value.action === "remove" ? [value.action, value.deleteTag ? "delete" : "keep"] : [value.action],
        args => ({ action: args[0] ?? "", deleteTag: args[1] !== "keep" })),
    setArchiveCategoriesMenu: bare("set-archive-categories"),
    setArchiveCategoryMenu: bare("set-archive-category-menu"),
    setArchiveChannelMenu: bare("set-archive-channel-menu"),
    setAttachmentsMenu: bare("set-attachments-menu"),
    /** Whether it lists the extra (non-Discord) authors (`e`) or Discord users (`d`). */
    setAuthorsMenu: codec<boolean>("set-authors-menu", isExtra => [isExtra ? "e" : "d"], args => args[0] === "e"),
    setDesignerRoleMenu: bare("set-designer-role-menu"),
    setEditorRolesMenu: bare("set-editor-roles-menu"),
    setEndorseRolesMenu: bare("set-endorse-roles-menu"),
    setHelperRoleMenu: bare("set-helper-role-menu"),
    setImagesMenu: bare("set-images-menu"),
    setTagsMenu: bare("set-tags-menu"),

    // Modals
    addAttachmentModal: bare("add-attachment-modal"),
    renameModal: bare("rename-modal"),
    addImageModal: bare("add-image-modal"),
    attachmentInfoModal: attachmentInfo("att-info-mdl"),
    /** The edited author's key or a compact identifier, or "" when adding one. */
    authorModal: codec<string>("author-modal", key => [key], args => args[0] ?? ""),
    dictionaryEditModal: one("dictionaryeditmodal"),
    editRevisionModal: one("edit-revision-modal"),
    factEditModal: one("facteditmodal"),
    /** The tag name is the final field. Keep literal separators so an edit never targets a different tag. */
    globalTagModal: codec<GlobalTagModalArgs>("global-tag-modal",
        value => value.originalName !== undefined ? [value.mode, value.originalName] : [value.mode],
        args => ({ mode: args[0] ?? "", originalName: args.length>1 ? args.slice(1).join(CUSTOM_ID_SEPARATOR) : undefined })),
    /** Legacy forms have the bare id. Manual announcements carry the edit token, generated ones the full basis. */
    publishAddSummaryModal: codec<string | void>("publish-add-summary-mdl",
        value => value ? [`draft-${value}`] : [],
        args => args[0]?.startsWith("draft-") ? (/^draft-(?:[0-9a-f]{16}|edit-\d{17,20})$/.test(args[0]) ? args[0].slice(6) : null) : undefined),
    setTemplateModal: bare("set-template-modal"),
} as const;
