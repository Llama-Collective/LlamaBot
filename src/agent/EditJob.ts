import type { Snowflake } from "discord.js";
import type { JSONSchema7 } from "json-schema";
import { z } from "zod";
import type { Submission } from "../submissions/Submission.js";
import type { StyleInfo, SubmissionRecords } from "../utils/MarkdownUtils.js";
import { getEffectiveStyle, submissionRecordToMarkdown } from "../utils/MarkdownUtils.js";
import { runAgent } from "./Agent.js";
import { lineDiff, oneLine, sectionsForModel, validateEditAnswer } from "./AgentRules.js";

/**
 * A text edit of the post from a person's instruction (§11.3 B "Ask AI to edit", and typed requests, decision 68): the
 * agent reads the current revision's sections and the archive's schema, and answers only the sections it changes. The
 * answer is checked against the schema (validateEditAnswer) before anyone sees it; nothing is changed here.
 */

/** One section of an answer; shared by the edit and the trivial-fix calls. */
export const SECTION_SCHEMA = z.object({
    key: z.string().describe("The section's key, exactly as in the schema."),
    text: z.string().nullable().describe("The whole new text, for a text (\"string\") section; null for a list section."),
    items: z.array(z.object({
        text: z.string().describe("The item's text."),
        subitems: z.array(z.string()).describe("Nested items under it; usually empty."),
    })).nullable().describe("The whole new list, for a list (\"array\") section; null for a text section."),
    remove: z.boolean().describe("True only to delete an optional section entirely."),
});

const EDIT_SCHEMA = z.object({
    summary: z.string().describe("What the edit changes, at most 12 words, lower case, e.g. \"mentions that it needs 2 hoppers\"."),
    sections: z.array(SECTION_SCHEMA).describe("Only the sections that change, each complete."),
});

const INSTRUCTIONS = `You edit one post of a Minecraft technical archive, following a person's instruction.
You get the post's sections (current_sections, by key), the archive's schema (which sections exist, whether each is text or a list, and what each is for), and the instruction.
Change only what the instruction asks; keep everything else word for word, including the author's wording, numbers and links. Do not invent facts.
Answer with a one-line summary and the sections you change, each given whole. Use only keys from the schema; a text section takes text, a list section takes items.
If the instruction asks for nothing you can do in the post's text, answer with no sections.`;

export type EditProposal = {
    baseRevisionId: Snowflake | null;
    records: SubmissionRecords;
    styles: Record<string, StyleInfo>;
    summary: string;
    changed: string[];
};

/** What the schema says, compact: each section's key, kind, whether required, and its description. */
export function schemaForModel(submission: Submission): string {
    return archiveSchemaForModel(submission.getGuildHolder().getSchema());
}

export function archiveSchemaForModel(schema: JSONSchema7): string {
    const required = new Set(schema.required ?? []);
    const lines: string[] = [];
    for (const [key, prop] of Object.entries(schema.properties ?? {})) {
        if (typeof prop !== "object") continue;
        lines.push(`${key}: ${prop.type === "array" ? "list" : "text"}${required.has(key) ? ", required" : ", optional"}${prop.description ? `: ${prop.description}` : ""}`);
    }
    return lines.join("\n");
}

/** The agent's edit of the current revision, validated; null on no revision, no model, no budget or nothing valid. */
export async function proposeEdit(submission: Submission, instruction: string, chargeTo: string): Promise<EditProposal | null> {
    const revisions = submission.getRevisionsManager();
    const ref = revisions.getCurrentRevision();
    const current = ref ? await revisions.getRevisionById(ref.id) : null;
    if (!current) return null;
    const answer = await runAgent({
        holder: submission.getGuildHolder(),
        chargeTo,
        instructions: INSTRUCTIONS,
        material: {
            current_sections: JSON.stringify(sectionsForModel(current.records), null, 1),
            schema: schemaForModel(submission),
            instruction: instruction.slice(0, 1000),
        },
        schema: EDIT_SCHEMA,
        estimate: 12_000,
    });
    if (!answer) return null;
    const valid = validateEditAnswer(answer.sections, submission.getGuildHolder().getSchema(), current.records);
    if (!valid) return null;
    return { baseRevisionId: current.id, records: valid.records, styles: current.styles, summary: oneLine(answer.summary) || "AI edit", changed: valid.changed };
}

/** The changed sections as a diff, for a preview: each section's heading, then its lines marked - and +, cut to `max`. */
export function sectionsDiff(submission: Submission, before: SubmissionRecords, after: SubmissionRecords, styles: Record<string, StyleInfo>, keys: readonly string[], max = 3800): string {
    const schemaStyles = submission.getGuildHolder().getSchemaStyles();
    const parts: string[] = [];
    for (const key of keys) {
        const style = getEffectiveStyle(key, schemaStyles, styles);
        const was = before[key] !== undefined ? submissionRecordToMarkdown(before[key], style) : "";
        const is = after[key] !== undefined ? submissionRecordToMarkdown(after[key], style) : "";
        const diff = lineDiff(was, is).filter(line => line.trim().length > 0).map(line => line.replaceAll("```", "'''"));
        const heading = `**${style.headerText}**${after[key] === undefined ? " (removed)" : before[key] === undefined ? " (added)" : ""}`;
        const used = parts.reduce((sum, part) => sum + part.length + 1, 0);
        const room = max - used - heading.length - 40;
        if (room < 200) {
            parts.push(`(${keys.length - parts.length} more section${keys.length - parts.length === 1 ? "" : "s"} changed)`);
            break;
        }
        let body = diff.join("\n");
        if (body.length > room) body = `${body.slice(0, room)}\n(cut short)`;
        parts.push(`${heading}\n\`\`\`diff\n${body}\n\`\`\``);
    }
    return parts.join("\n");
}
