import type { GuildHolder } from "../GuildHolder.js";

/**
 * Sections other features add to the staff review board and the weekly staff digest (§11.6.2, §11.9 I), so the board
 * (L7) knows nothing of them: archive health (L9) adds its items here. A section gives lines of Markdown, or nothing
 * when it has nothing to say; it never throws (a failure leaves the section out).
 */

export type BoardSection = {
    readonly id: string;
    /** Sections are shown by order, lowest first, after the board's own list. */
    readonly order: number;
    /** A heading, without the Markdown marks. */
    readonly title: string;
    /** The section's lines for this archive, at most a few; empty when there is nothing to show. */
    lines(holder: GuildHolder, now: number): Promise<string[]>;
};

const boardSections: BoardSection[] = [];
const digestSections: BoardSection[] = [];

function add(list: BoardSection[], section: BoardSection): void {
    const at = list.findIndex(entry => entry.id === section.id);
    if (at >= 0) list.splice(at, 1);
    list.push(section);
    list.sort((a, b) => a.order - b.order);
}

export function registerBoardSection(section: BoardSection): void {
    add(boardSections, section);
}

export function registerDigestSection(section: BoardSection): void {
    add(digestSections, section);
}

/** Each section's title and lines, leaving out sections with nothing to show and any that fail. */
async function render(list: readonly BoardSection[], holder: GuildHolder, now: number): Promise<{ title: string; lines: string[] }[]> {
    const out: { title: string; lines: string[] }[] = [];
    for (const section of list) {
        const lines = await section.lines(holder, now).catch(error => {
            console.error(`Board section ${section.id} failed:`, error);
            return [] as string[];
        });
        if (lines.length > 0) out.push({ title: section.title, lines });
    }
    return out;
}

export function renderBoardSections(holder: GuildHolder, now: number): Promise<{ title: string; lines: string[] }[]> {
    return render(boardSections, holder, now);
}

export function renderDigestSections(holder: GuildHolder, now: number): Promise<{ title: string; lines: string[] }[]> {
    return render(digestSections, holder, now);
}
