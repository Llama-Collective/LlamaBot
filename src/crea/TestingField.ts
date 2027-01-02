import { escapeMarkdown, type APIEmbedField } from "discord.js";
import { coverageLine, currentCounts, outcomeLine } from "./FindingOverview.js";
import { count } from "../ui/Design.js";
import { findingAppearance, recordLink, type CreaFinding, type CreaRecordState } from "./CreaRecord.js";
import { compareTestFiles, testFileDetail } from "./TestedFiles.js";
import type { BaseAttachment } from "../submissions/Attachment.js";

/** Prefer the whole check. When close to Discord's limit, keep a complete evidence link
 * rather than cutting a line mid-claim or truncating a URL. */
export function testingField(summary: CreaRecordState, latest: CreaFinding | undefined, draft: string | undefined, room: number,
    selected?: readonly Pick<BaseAttachment, "id" | "hash" | "name">[] | null): APIEmbedField | null {
    if (!summary.people) return null;
    const counts = currentCounts(summary, selected);
    const totals = counts && outcomeLine(counts);
    const coverage = counts && coverageLine(counts);
    if (latest?.excluded || (counts && latest && (latest.outcome === "invalid" || latest.supersededBy || latest.files?.some(f => f.changed)))) latest = undefined;
    const old = latest && (!draft || latest.revision !== draft);
    const files = testFileDetail(compareTestFiles(latest ? latest.files : summary.files, selected));
    const note = files?.outdated ? " · Potentially outdated" : old ? " · Earlier draft" : "";
    const name = totals ? "Crea testing · " + totals : `Crea testing${latest ? ` · ${findingAppearance(latest.outcome).label}` : ""}${note}`;
    const available = Math.min(1024, room - name.length);
    const link = `[${latest ? "View evidence" : "Testing record"}](<${recordLink(summary.id, latest)}>)`;
    if (available < link.length) return null;
    const activity = summary.timelines ? `${count(summary.timelines, "timeline")} saved` : "Session opened";
    const people = count(summary.people, "participant");
    const lines = latest ? [
        `**Tried**  ${escapeMarkdown(latest.tried)}`,
        `**Observed**  ${escapeMarkdown(latest.observed)}`,
    ] : totals ? [] : [`${activity}  ·  No assistant findings yet`];
    const by = latest ? `${escapeMarkdown(latest.tester)}  ·  <t:${Math.floor(latest.at / 1000)}:R>` : people;
    if (latest && totals) lines.unshift("**" + findingAppearance(latest.outcome).label + "**" + note);
    if (coverage) lines.push(coverage);
    const source = `${link}  ·  ${by}`;
    const fileLine = files && `**${files.label}**  ${files.text}`;
    const full = fileLine ? [...lines, fileLine] : lines;
    const value = [[...full, source].join("\n"), [...full, link].join("\n"),
        ...(files?.outdated ? [fileLine + "\n" + link] : []),
        [...lines, source].join("\n"), [...lines, link].join("\n"), source, link].find(s => s.length <= available)!;
    return { name, value };
}
