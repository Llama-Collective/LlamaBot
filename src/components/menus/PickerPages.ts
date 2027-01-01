import { selectionLimit } from "../../submissions/Attachment.js";
import { ButtonBuilder, ButtonStyle, StringSelectMenuBuilder, StringSelectMenuOptionBuilder } from "discord.js";
import { codec } from "../CustomIds.js";
import { requireLimit, SELECT_OPTIONS, checkText, OPTION_TEXT, LEGACY_ROWS, BUTTONS_PER_ROW } from "../../ui/DiscordLimits.js";
import { buttons, silent } from "../../ui/Design.js";
import { truncateStringWithEllipsis } from "../../utils/StringUtils.js";

export function optionText(text: string, fallback = "Untitled"): string {
    return truncateStringWithEllipsis(text.replace(/\s+/g, " ").trim() || fallback, OPTION_TEXT, "…");
}

export function defaultIds(ids: readonly string[], exists: (id: string) => boolean) {
    const valid = [...new Set(ids.filter((id) => id && exists(id)))];
    requireLimit(
        valid.length <= SELECT_OPTIONS,
        "The current selection exceeds Discord’s 25-item menu limit. Reduce the selection before replacing it here."
    );
    return valid;
}

// The reserved value is longer than a forum tag and cannot collide with a snowflake.
const navigation = "llama-menu-page-number:";
export function menuDestination(value: string) {
    if (!value.startsWith(navigation)) return null;
    const match = /^(\d{1,6})(?:\/(\d{1,20}))?$/.exec(value.slice(navigation.length));
    requireLimit(match, "Reopen the menu to pick another page.");
    return { page: Number(match[1]), category: match[2] };
}

/** Single-choice lists spend at most two of their 25 entries on previous and next. */
export function choiceMenu<T>(
    menu: StringSelectMenuBuilder,
    items: readonly T[],
    option: (item: T) => StringSelectMenuOptionBuilder,
    page = 0,
    category?: string
) {
    requireLimit(items.length, "There are no available choices here. Choose another category or check the archive settings.");
    const width = items.length <= SELECT_OPTIONS ? SELECT_OPTIONS : SELECT_OPTIONS - 2;
    const pages = Math.ceil(items.length / width);
    const current = Math.max(0, Math.min(page, pages - 1));
    const value = (index: number) => navigation + index + (category ? "/" + category : "");
    if (current > 0) menu.addOptions({ label: "Previous page", value: value(current - 1) });
    menu.addOptions(items.slice(current * width, (current + 1) * width).map(option));
    if (current + 1 < pages) menu.addOptions({ label: "Next page", value: value(current + 1) });
    if (pages > 1)
        menu.setPlaceholder(
            truncateStringWithEllipsis(menu.data.placeholder || "Choose", 120) + `  ·  ${current + 1} of ${pages}`
        );
    return menu;
}

const lists = ["images", "files", "credits", "edit-credits", "edit-images", "edit-files"] as const;
export type PickerTarget = { list: (typeof lists)[number]; page: number };
export const pickerPage = codec<PickerTarget>(
    "picker-page",
    (value) => [value.list, String(value.page)],
    (args) => {
        const list = lists.find((name) => name === args[0]);
        return list && /^\d{1,6}$/.test(args[1] ?? "") && args.length === 2 ? { list, page: Number(args[1]) } : null;
    }
);

export function navigationButtons(list: PickerTarget["list"], current: number, pages: number) {
    const nav = [];
    const go = (page: number, label: string) =>
        new ButtonBuilder().setStyle(ButtonStyle.Secondary).setCustomId(pickerPage.write({ list, page })).setLabel(label);
    if (current > 0) nav.push(go(current - 1, "Previous"));
    if (current + 1 < pages) nav.push(go(current + 1, "Next"));
    return nav;
}

/** Bound even unusually long legacy author and attachment lists to one private response at a time. */
export function editOptions<T>(
    title: string,
    list: PickerTarget["list"],
    values: readonly T[],
    render: (value: T, index: number) => ButtonBuilder,
    requested = 0
) {
    const width = BUTTONS_PER_ROW * (values.length > BUTTONS_PER_ROW * LEGACY_ROWS ? LEGACY_ROWS - 1 : LEGACY_ROWS);
    const pages = Math.max(1, Math.ceil(values.length / width));
    const current = Math.max(0, Math.min(requested, pages - 1));
    const start = current * width;
    const choices = values.slice(start, start + width).map((value, i) => render(value, start + i));
    const rows = [];
    for (let i = 0; i < choices.length; i += BUTTONS_PER_ROW) rows.push(buttons(...choices.slice(i, i + BUTTONS_PER_ROW)));
    const nav = navigationButtons(list, current, pages);
    if (nav.length) rows.push(buttons(...nav));
    return { content: title + (pages > 1 ? `   ·   ${current + 1} of ${pages}` : ""), components: rows, allowedMentions: silent };
}

/** Keep every selected item on every page. A submit replaces the whole selection, never just one page. */
export function fileChoices<T extends { id: string }>(
    available: readonly T[],
    selected: readonly T[],
    images: boolean,
    page = 0
) {
    const chosen = new Map(selected.map((file) => [file.id, file]));
    requireLimit(chosen.size <= selectionLimit(images), images ? "Select at most five images." : "Select at most ten files.");
    const other = [...new Map(available.filter((file) => !chosen.has(file.id)).map((file) => [file.id, file])).values()];
    const width = SELECT_OPTIONS - chosen.size;
    const pages = Math.max(1, Math.ceil(other.length / width));
    const current = Math.max(0, Math.min(page, pages - 1));
    const items = [...chosen.values(), ...other.slice(current * width, (current + 1) * width)];
    for (const item of items) checkText(item.id, OPTION_TEXT, "The upload identifier");
    const nav = navigationButtons(images ? "images" : "files", current, pages);
    return { items, nav, suffix: pages > 1 ? `  ·  ${current + 1} of ${pages}` : "" };
}
