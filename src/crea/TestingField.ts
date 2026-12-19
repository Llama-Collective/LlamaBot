import { escapeMarkdown, type APIEmbedField } from "discord.js";
import { count } from "../ui/Design.js";
import { recordLink, type CreaFinding, type CreaRecordState } from "./CreaRecord.js";

/** Prefer the whole check. When close to Discord's limit, keep a complete evidence link
 * rather than cutting a line mid-claim, dropping the next check or truncating a URL. */
export function testingField(summary: CreaRecordState, latest: CreaFinding | undefined, draft: string | undefined, room: number): APIEmbedField | null {
    if (!summary.people) return null;
    const old = latest && (!draft || latest.revision !== draft);
    const name = old ? "Crea testing · Earlier draft" : "Crea testing";
    const available = Math.min(1024, room - name.length);
    const link = `[${latest ? "View evidence" : "Testing record"}](<${recordLink(summary.id, latest)}>)`;
    if (available < link.length) return null;
    const activity = summary.timelines ? `${count(summary.timelines, "timeline")} saved` : "Session opened";
    const people = count(summary.people, "participant");
    const lines = latest ? [
        `**Tried**  ${escapeMarkdown(latest.tried)}`,
        `**Observed**  ${escapeMarkdown(latest.observed)}`,
        `**Next check**  ${escapeMarkdown(latest.next)}`,
    ] : [`${activity}  ·  No assistant findings yet`];
    const by = latest ? `${escapeMarkdown(latest.tester)}  ·  <t:${Math.floor(latest.at / 1000)}:R>` : people;
    const source = `${link}  ·  ${by}`;
    const value = [[...lines, source].join("\n"), [...lines, link].join("\n"), source, link].find(s => s.length <= available)!;
    return { name, value };
}
