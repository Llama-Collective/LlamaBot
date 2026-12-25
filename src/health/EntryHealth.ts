import type { ArchiveEntryData } from "../archive/ArchiveEntry.js";
import { isFeatureOn } from "../features/Features.js";
import type { GuildHolder } from "../GuildHolder.js";
import type { Submission } from "../submissions/Submission.js";
import { SubmissionConfigs } from "../submissions/SubmissionConfigs.js";
import type { EntryRelationKind } from "../submissions/SubmissionState.js";
import { entryVersionRange } from "./VersionRange.js";

/** Only confirmed metadata travels with the published entry. */
export function addHealthFields(holder: GuildHolder, submission: Submission, entry: ArchiveEntryData): void {
    if (!isFeatureOn(holder, "archiveHealth")) return;
    const range = entryVersionRange(entry.records);
    if (range) entry.versionRange = range;
    const relations = submission.getConfigManager().getConfig(SubmissionConfigs.RELATIONS);
    if (relations.length) entry.relations = relations.map(({ kind, code }) => ({ kind, code }));
}

export const RELATION_LABEL: Record<EntryRelationKind, string> = {
    "supersedes": "Supersedes",
    "superseded-by": "A newer version exists",
    "variant-of": "Variant of",
    "derived-from": "Derived from",
    "uses-component-from": "Uses a component from",
};

export function relationLines(entry: ArchiveEntryData): string[] {
    return (entry.relations ?? []).map(({ kind, code }) => `${RELATION_LABEL[kind]}: ${code}`);
}

const RELATION_PHRASES: readonly [RegExp, EntryRelationKind][] = [
    [/\b(?:superseded by|replaced by|newer version is)\b/i, "superseded-by"],
    [/\b(v\d+|version \d+|newer version|improved version|upgrade|update) of\b|\breplaces\b|\bsupersedes\b/i, "supersedes"],
    [/\bvariant of\b|\bvariation of\b|\balternative to\b|\bversion of\b/i, "variant-of"],
    [/\buses\b.*\bfrom\b|\bcomponent from\b|\bmodule from\b/i, "uses-component-from"],
    [/\bbased on\b|\bderived from\b|\binspired by\b|\bmodified\b|\bmod of\b|\bfork of\b/i, "derived-from"],
];

export type RelationMention = { kind: EntryRelationKind; code: string; sentence: string };

/** Every proposed link needs a matching phrase and an actual code from this archive in the same clause. */
export function relationMentions(text: string, codes: ReadonlySet<string>, own: readonly string[]): RelationMention[] {
    const out: RelationMention[] = [];
    const seen = new Set<string>();
    for (const sentence of text.split(/\n+|(?<=[.!?;])\s+|,\s+(?=(?:and )?(?:uses|based|derived|variant|supersedes|replaces)\b)/i)) {
        const kind = RELATION_PHRASES.find(([phrase]) => phrase.test(sentence))?.[1];
        if (!kind) continue;
        for (const match of sentence.matchAll(/\b([A-Z]{1,10}\d{1,6})\b/gi)) {
            const code = match[1].toUpperCase();
            const key = `${kind}:${code}`;
            if (!codes.has(code) || own.includes(code) || seen.has(key)) continue;
            seen.add(key);
            out.push({ kind, code, sentence: sentence.trim().slice(0, 240) });
        }
    }
    return out;
}
