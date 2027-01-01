import { button, buttons } from "./Design.js";

/** The list may shrink between two clicks. Return the last nonempty page in that case. */
export function pageBounds(total: number, size: number, requested: number) {
    const pages = Math.max(1, Math.ceil(total / size));
    const page = Math.min(pages, Math.max(1, requested));
    return { page, pages, start: (page - 1) * size, end: page * size };
}

export function pageControls(page: number, pages: number, id: (number: number) => string) {
    if (pages <= 1) return [];
    const actions = [];
    if (pages > 3 && page > 2) actions.push(button(id(1), "First"));
    if (page > 1) actions.push(button(id(page - 1), "Previous"));
    if (page < pages) actions.push(button(id(page + 1), "Next"));
    if (pages > 3 && page < pages - 1) actions.push(button(id(pages), "Last"));
    return [buttons(...actions)];
}
