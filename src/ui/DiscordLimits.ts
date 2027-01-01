import {
    ButtonStyle,
    ComponentType as Type,
    type APIMessageComponent,
    type APIModalComponent,
    type APIModalInteractionResponseCallbackData,
    type APISelectMenuComponent,
} from "discord.js";
import { MAX_COMPONENTS, MAX_DISPLAY_TEXT } from "../review/MessagePacking.js";

/** https://docs.discord.com/developers/components/reference
 * The builders validate some setters immediately, others at serialization, and leave aggregate
 * limits to the API. Check before both boundaries. Never truncate an identity or a stored edit.
 */
export const BUTTON_LABEL = 80;
export const BUTTON_URL = 512;
export const CUSTOM_ID = 100;
export const OPTION_TEXT = 100;
export const SELECT_OPTIONS = 25;
export const BUTTONS_PER_ROW = 5;
export const LEGACY_ROWS = 5;
export const MODAL_FIELDS = 5;
export const MODAL_LABEL = 45;
export const INPUT_VALUE = 4000;
export const MAX_FILES = 10;
export const MEDIA_DESCRIPTION = 1024;
export const MAX_MENTIONS = 100;
export const MAX_THREAD_NAME = 100;
export const MAX_APPLIED_TAGS = 5;
export const MAX_FORUM_TAGS = 20;
export const MAX_TAG_NAME = 20;
export const MAX_REQUEST_BYTES = 25 * 1024 * 1024;
export const DEFAULT_UPLOAD_BYTES = 20 * 1024 * 1024;

/** Safe for display. Do not include user data, message payloads, URLs or exception text. */
export class DiscordLimitError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "DiscordLimitError";
    }
}

export function requireLimit(ok: unknown, message: string): asserts ok {
    if (!ok) throw new DiscordLimitError(message);
}

export function checkText(text: string | undefined, max: number, name: string, optional = false): void {
    if (optional && text === undefined) return;
    requireLimit(
        typeof text === "string" && !!text.trim() && text.length <= max,
        `${name} needs 1–${max} characters. Shorten it or choose a different value.`
    );
}

/** For prefilled values. A clipped field could erase the rest when an unrelated field is submitted. */
export function editableText(value: string, field: string, max = INPUT_VALUE): string {
    requireLimit(value.length <= max, `${field} exceeds Discord’s ${max}-character field limit. The original is unchanged.`);
    return value;
}

export function discordUrl(url?: string | null, max = 2048): boolean {
    return !!url && url.length <= max && /^https?:\/\//i.test(url) && !/[\u0000-\u0020<>]/.test(url) && URL.canParse(url);
}

export function discordMedia(value?: string | null): boolean {
    return discordUrl(value) || (!!value && value.length <= 2048 && /^attachment:\/\/[^\n\r/]+$/.test(value));
}

export function serialized<T>(source: unknown, name: string): T {
    try {
        return (
            source && typeof source === "object" && "toJSON" in source && typeof source.toJSON === "function"
                ? source.toJSON()
                : source
        ) as T;
    } catch (error) {
        if (error instanceof DiscordLimitError) throw error;
        throw new DiscordLimitError(`Discord can’t display this ${name}. Try a smaller selection or reopen it.`);
    }
}

type Node = APIMessageComponent | APIModalComponent;

function count(n: number, min: number, max: number, item: string) {
    requireLimit(Number.isInteger(n) && n >= min && n <= max, `Discord allows ${min}–${max} ${item}. Try a smaller selection.`);
}

function checkSelect(menu: APISelectMenuComponent, modal: boolean): void {
    const max = menu.max_values ?? 1;
    const min = menu.min_values ?? 1;
    count(max, 1, SELECT_OPTIONS, "selections per menu");
    count(min, 0, max, "required selections");
    requireLimit(!modal || min > 0 || menu.required === false, "An optional menu must allow an empty selection.");
    checkText(menu.placeholder, 150, "The menu hint", true);
    if (menu.type === Type.StringSelect) {
        count(menu.options.length, max, SELECT_OPTIONS, "choices per menu");
        const values = new Set<string>();
        let defaults = 0;
        for (const option of menu.options) {
            checkText(option.label, OPTION_TEXT, "The option label");
            checkText(option.description, OPTION_TEXT, "The option description", true);
            checkText(option.value, OPTION_TEXT, "The option identifier");
            requireLimit(!values.has(option.value), "Two choices point to the same item. Reopen the menu.");
            values.add(option.value);
            if (option.default) defaults++;
        }
        count(defaults, 0, max, "preselected choices");
    } else if (menu.default_values?.length) {
        count(menu.default_values.length, min, max, "preselected choices");
        const ids = menu.default_values.map((value) => value.id);
        requireLimit(new Set(ids).size === ids.length, "A default choice appears twice. Reopen the menu.");
    }
}

function isSelect(type: Type): boolean {
    return (
        type === Type.StringSelect ||
        type === Type.UserSelect ||
        type === Type.ChannelSelect ||
        type === Type.RoleSelect ||
        type === Type.MentionableSelect
    );
}

/** Inspect every nested row, accessory and label. A custom ID is unique across the entire message. */
export function checkComponents(sources: readonly unknown[], mode: "legacy" | "v2" | "modal"): void {
    const modal = mode === "modal";
    requireLimit(Array.isArray(sources), "This layout is missing its controls.");
    if (modal) count(sources.length, 1, MODAL_FIELDS, "fields per form");
    else if (mode === "legacy") count(sources.length, 0, LEGACY_ROWS, "rows per message");
    const actions = new Set<string>();
    const ids = new Set<number>();
    let nodes = 0,
        text = 0;

    function visit(item: Node, parent?: Type) {
        requireLimit(item && typeof item === "object", "A control is missing. Reopen the menu.");
        nodes++;
        if (item.id) {
            requireLimit(
                Number.isInteger(item.id) && item.id > 0 && item.id <= 0xffffffff && !ids.has(item.id),
                "The layout has a repeated or invalid component number."
            );
            ids.add(item.id);
        }
        if ("custom_id" in item && item.custom_id !== undefined) {
            checkText(item.custom_id, CUSTOM_ID, "The action identifier");
            requireLimit(!actions.has(item.custom_id), "Two controls have the same action. Reopen the menu.");
            actions.add(item.custom_id);
        }
        if (parent === undefined) {
            if (mode === "legacy") requireLimit(item.type === Type.ActionRow, "Use a row for these controls.");
            if (modal)
                requireLimit(
                    item.type === Type.Label || item.type === Type.TextDisplay || item.type === Type.ActionRow,
                    "This input needs a label."
                );
        }
        if (modal && parent === Type.Label) {
            requireLimit(
                item.type === Type.TextInput || item.type === Type.FileUpload || isSelect(item.type),
                "Use a text input, menu or file input under this label."
            );
        }
        switch (item.type) {
            case Type.ActionRow: {
                const row = item.components;
                count(row.length, 1, BUTTONS_PER_ROW, "buttons per row");
                if (modal) requireLimit(row.length === 1 && row[0].type === Type.TextInput, "Use one text input per form row.");
                else
                    requireLimit(
                        row.every((child) => child.type === Type.Button) || (row.length === 1 && isSelect(row[0].type)),
                        "A row needs up to five buttons or one menu."
                    );
                for (const child of row) visit(child, item.type);
                break;
            }
            case Type.Button:
                requireLimit(
                    !modal && (parent === Type.ActionRow || parent === Type.Section),
                    "A button needs a row or section."
                );
                if (item.style === ButtonStyle.Premium) {
                    requireLimit(
                        item.sku_id && !("label" in item || "emoji" in item || "url" in item || "custom_id" in item),
                        "A premium button needs a product identifier only."
                    );
                    break;
                }
                count(item.style, ButtonStyle.Primary, ButtonStyle.Link, "for this button style");
                checkText(item.label, BUTTON_LABEL, "The button label", true);
                requireLimit(item.label || item.emoji, "A button needs a label or emoji.");
                if (item.style === ButtonStyle.Link) {
                    requireLimit(
                        discordUrl(item.url, BUTTON_URL) && !("custom_id" in item && item.custom_id),
                        "This link is too long for a button. Use a direct link of up to 512 characters."
                    );
                } else {
                    checkText(item.custom_id, CUSTOM_ID, "The action identifier");
                    requireLimit(!("url" in item && item.url), "An action button cannot also be a link.");
                }
                break;
            case Type.StringSelect:
            case Type.RoleSelect:
            case Type.MentionableSelect:
            case Type.ChannelSelect:
            case Type.UserSelect:
                requireLimit(parent === (modal ? Type.Label : Type.ActionRow), "A menu needs a row or form label.");
                checkText(item.custom_id, CUSTOM_ID, "The menu identifier");
                checkSelect(item, modal);
                break;
            case Type.Label:
                requireLimit(modal && !parent, "A label belongs at the top of a form.");
                checkText(item.label, MODAL_LABEL, "The input label");
                checkText(item.description, 100, "The input description", true);
                visit(item.component, item.type);
                break;
            case Type.TextInput: {
                requireLimit(modal && !!parent, "A text input needs a form.");
                count(item.style, 1, 2, "for this input style");
                checkText(item.custom_id, CUSTOM_ID, "The input identifier");
                checkText(item.label, MODAL_LABEL, "The input label", parent === Type.Label);
                checkText(item.placeholder, 100, "The input hint", true);
                const max = item.max_length ?? INPUT_VALUE;
                count(max, 1, INPUT_VALUE, "characters per input");
                count(item.min_length ?? 0, 0, max, "required characters");
                if (item.value) editableText(item.value, "The saved text", max);
                break;
            }
            case Type.FileUpload: {
                requireLimit(modal && parent === Type.Label, "A file input needs a form label.");
                checkText(item.custom_id, CUSTOM_ID, "The file input identifier");
                const max = item.max_values ?? 1;
                count(max, 1, MAX_FILES, "uploads per input");
                count(item.min_values ?? 1, item.required === false ? 0 : 1, max, "required uploads");
                break;
            }
            case Type.TextDisplay:
                checkText(item.content, MAX_DISPLAY_TEXT, "The displayed text");
                text += item.content.length;
                break;
            case Type.Container:
                requireLimit(!parent && mode === "v2" && item.components.length, "A container needs content.");
                for (const child of item.components) visit(child, item.type);
                break;
            case Type.Section:
                count(item.components.length, 1, 3, "text blocks per section");
                requireLimit(
                    item.components.every((child) => child.type === Type.TextDisplay) &&
                        (item.accessory?.type === Type.Button || item.accessory?.type === Type.Thumbnail),
                    "A section needs text and a button or thumbnail."
                );
                for (const child of item.components) visit(child, item.type);
                visit(item.accessory, item.type);
                break;
            case Type.Thumbnail:
                requireLimit(parent === Type.Section, "A thumbnail needs a section.");
                requireLimit(discordMedia(item.media?.url), "This thumbnail needs an image link or an attached file.");
                checkText(item.description ?? undefined, MEDIA_DESCRIPTION, "The image description", true);
                break;
            case Type.MediaGallery:
                count(item.items.length, 1, 10, "items per gallery");
                for (const media of item.items) {
                    requireLimit(discordMedia(media.media?.url), "Each gallery image needs a link or an attached file.");
                    checkText(media.description ?? undefined, MEDIA_DESCRIPTION, "The image description", true);
                }
                break;
            case Type.File:
                requireLimit(
                    item.file?.url?.startsWith("attachment://") && discordMedia(item.file.url),
                    "A file component needs an attached file."
                );
                break;
            case Type.Separator:
                break;
            default:
                throw new DiscordLimitError("This type of control isn’t supported here.");
        }
    }
    for (const source of sources) visit(serialized<Node>(source, modal ? "form" : "control"));
    if (!modal) count(nodes, 0, MAX_COMPONENTS, "components per message, including nested controls");
    count(text, 0, MAX_DISPLAY_TEXT, "characters across all text blocks");
}

export function checkModal(source: unknown): void {
    const modal = serialized<APIModalInteractionResponseCallbackData>(source, "form");
    requireLimit(modal && typeof modal === "object", "This form is missing. Reopen it.");
    checkText(modal.title, MODAL_LABEL, "The form title");
    checkText(modal.custom_id, CUSTOM_ID, "The form identifier");
    checkComponents(modal.components, "modal");
}
