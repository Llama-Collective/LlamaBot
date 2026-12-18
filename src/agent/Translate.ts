import { z } from "zod";
import type { GuildHolder } from "../GuildHolder.js";
import { isFeatureOn } from "../features/Features.js";
import { runAgent } from "./Agent.js";

/**
 * Translation on request (decision 77): a message into the archive's language. No archive names a language today, so
 * it is English. The person who asked sees the result (the caller answers privately); nothing is posted.
 */

/** The archive's language. There is no such setting yet: English for every archive. */
export function archiveLanguage(_holder: GuildHolder): string {
    return "English";
}

const TEXT_MAX = 4000;

const ANSWER = z.object({
    sourceLanguage: z.string().describe("The language the text is written in, in English, e.g. \"German\"."),
    translation: z.string().describe("The whole text in the target language, keeping Markdown, links, mentions, numbers and Minecraft terms."),
});

/** The text in the archive's language, or null when the agent is off, out of budget or fails (decision 77). */
export async function translateText(holder: GuildHolder, text: string, chargeTo: string): Promise<string | null> {
    if (!isFeatureOn(holder, "submissionAgent") && !isFeatureOn(holder, "messageMenu")) return null;
    const source = text.trim().slice(0, TEXT_MAX);
    if (!source) return null;
    const language = archiveLanguage(holder);
    const answer = await runAgent({
        holder,
        chargeTo,
        instructions: `Translate the text (text) into ${language}, faithfully and completely, for members of a Minecraft technical community. Do not add, explain or answer anything. If it is already in ${language}, give it back unchanged.`,
        material: { text: source },
        schema: ANSWER,
        estimate: Math.ceil(source.length / 2) + 2_000,
    });
    const translation = answer?.translation.trim();
    return translation ? translation : null;
}
