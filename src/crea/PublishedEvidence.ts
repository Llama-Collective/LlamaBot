import { escapeMarkdown } from "discord.js";
import type { ArchiveEntryData } from "../archive/ArchiveEntry.js";
import type { CreaFinding, CreaRecordSnapshot } from "./CreaRecord.js";
import { currentCounts, recordLink } from "./FindingOverview.js";
import { compareTestFiles } from "./TestedFiles.js";

const maxChecks = 2;

function readerText(value: string) {
    // A batch identifier is useful inside Crea. The evidence link already identifies the run.
    const text = value.replace(/\s+/g, " ").trim();
    return escapeMarkdown(text.replace(/^batch-\d+:\s+(?=\S)/i, "").replace(/;\s+(?=\d)/g, ". "));
}

/** Use the checks behind the verdict, even when the decisive finding predates the recent window.
 * Recheck each input against the actual archive files. A newer draft may use different uploads. */
export function publishedChecks(record: CreaRecordSnapshot, attachments?: ArchiveEntryData["attachments"]) {
    const counts = currentCounts(record, attachments);
    if (!counts || !record.people || !record.conversations) return [];
    const outcome = counts.fail ? "fail" : counts.pass ? "pass" : counts.mixed ? "mixed" : "unrated";
    if (!counts[outcome]) return [];
    const candidates = [record.featured, record.latest, ...record.recent ?? []];
    const checks: CreaFinding[] = [];
    for (const check of candidates) {
        if (!check || (check.outcome ?? "unrated") !== outcome || check.excluded || check.supersededBy ||
            check.files?.some(file => file.changed) || compareTestFiles(check.files, attachments)?.some(file => file.changed)) continue;
        if (checks.some(other => (other.at === check.at && other.conversation === check.conversation) ||
            (readerText(other.tried) === readerText(check.tried) && readerText(other.observed) === readerText(check.observed)))) continue;
        checks.push(check);
        if (checks.length >= Math.min(maxChecks, counts[outcome])) break;
    }
    return checks;
}

export function evidenceLines(record: CreaRecordSnapshot, attachments: ArchiveEntryData["attachments"]) {
    return publishedChecks(record, attachments).map(check => {
        const link = `[View evidence](<${recordLink(record.id, check)}>)`;
        const text = `**Test** · ${readerText(check.tried)}\n**Observed** · ${readerText(check.observed)}`;
        return {text, linked: text + " " + link};
    });
}

/** Only recognize the exact pairs emitted above. A user's arbitrary Testing notes must survive a refresh. */
export function generatedEvidence(lines: string[], record: string | undefined) {
    if (lines.length > maxChecks * 2 || lines.length % 2 || (lines.length && !record)) return false;
    for (let i = 0; i < lines.length; i += 2) {
        if (!/^\*\*Test\*\* · [^<>]+$/.test(lines[i])) return false;
        const result = /^\*\*Observed\*\* · [^<>]+?(?: \[View evidence\]\(<([^<>]+)>\))?$/.exec(lines[i+1]);
        if (!result) return false;
        if (result[1]) {
            const url = URL.parse(result[1]);
            const conversation = url?.searchParams.get("c");
            const at = Number(url?.searchParams.get("t"));
            if (!record || !conversation || !/^[\w-]{1,64}$/.test(conversation) || !Number.isSafeInteger(at) || at < 0 ||
                result[1] !== recordLink(record, {conversation, at})) return false;
        }
    }
    return true;
}
