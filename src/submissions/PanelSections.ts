import type { ButtonBuilder } from "discord.js";
import { isFeatureOn } from "../features/Features.js";
import type { Submission } from "./Submission.js";

/**
 * The submission panel's parts that come from the bot's own features (plan §16.7, §11.3 G). Each feature registers one
 * section; the panel (src/embed/StarterEmbed.ts) shows them, in order, below today's checklist, only where the archive
 * turned `panel` on. A section that has nothing to show returns null.
 */

export type PanelPart = {
    /** One line for the top of the panel ("what happens next", §11.3 F). The first section that gives one wins. */
    readonly headline?: string;
    /** Lines added to the panel's text. */
    readonly lines?: readonly string[];
    /** Buttons for the panel's action rows. */
    readonly buttons?: readonly ButtonBuilder[];
};

export type PanelSection = {
    /** Unique, for logs. */
    readonly id: string;
    /** Lower first. */
    readonly order: number;
    render(submission: Submission): Promise<PanelPart | null>;
};

const sections: PanelSection[] = [];

/** Adds a section (each feature's module calls this once, when it is loaded). */
export function registerPanelSection(section: PanelSection): void {
    if (sections.some(existing => existing.id === section.id)) return;
    sections.push(section);
    sections.sort((a, b) => a.order - b.order);
}

export type PanelExtras = { headline: string | null; lines: string[]; buttons: ButtonBuilder[] };

/** What the sections add to this submission's panel; nothing where `panel` is off. A failing section is skipped. */
export async function renderPanelSections(submission: Submission): Promise<PanelExtras> {
    const extras: PanelExtras = { headline: null, lines: [], buttons: [] };
    if (!isFeatureOn(submission.getGuildHolder(), "panel")) return extras;
    for (const section of sections) {
        const part = await section.render(submission).catch(error => {
            console.error(`Panel section ${section.id} failed:`, error);
            return null;
        });
        if (!part) continue;
        if (part.headline && extras.headline === null) extras.headline = part.headline;
        if (part.lines) extras.lines.push(...part.lines);
        if (part.buttons) extras.buttons.push(...part.buttons);
    }
    return extras;
}
