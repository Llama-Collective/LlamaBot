import { codec } from "../components/CustomIds.js";
import { CREA_APP_URL } from "./CreaUrls.js";
import { compareTestFiles, type TestedFile } from "./TestedFiles.js";

export function recordLink(id: string, focus?: {readonly conversation: string; readonly at: number}): string {
    const url = new URL("record/", CREA_APP_URL.replace(/\/*$/, "/"));
    url.searchParams.set("r", id);
    if (focus) {
        url.searchParams.set("c", focus.conversation);
        url.searchParams.set("t", String(focus.at));
    }
    return url.href;
}

const keys = ["fail", "mixed", "pass", "unrated", "changed", "invalid", "superseded", "untested", "unknown"] as const;
export type FindingCounts = Readonly<Record<typeof keys[number], number> & {excluded?: number}>;

export function findingCounts(value: unknown): FindingCounts | undefined {
    if (!value || typeof value !== "object") return;
    const counts = {} as Record<typeof keys[number], number>;
    for (const key of keys) {
        const n = (value as Record<string, unknown>)[key];
        if (typeof n !== "number" || !Number.isSafeInteger(n) || n < 0 || n > 1_000_000_000) return;
        counts[key] = n;
    }
    const extra = (value as Record<string, unknown>).excluded;
    return typeof extra === "number" && Number.isSafeInteger(extra) && extra > 0 && extra <= 1_000_000_000
        ? {...counts, excluded: extra} : counts;
}

/** Don't show a passing total against newly replaced files in the interval
 * between a local draft change and Crea's next record response. */
export function currentCounts(record: { counts?: FindingCounts; files?: readonly TestedFile[] },
    selected?: readonly Pick<import("../submissions/Attachment.js").BaseAttachment, "id" | "name" | "hash">[] | null) {
    const counts = findingCounts(record.counts);
    if (!counts) return;
    if (compareTestFiles(record.files, selected)?.some((file, i) => !!file.changed !== !!record.files?.[i]?.changed)) return;
    return counts;
}

export function outcomeLine(c: FindingCounts): string {
    const total = c.pass + c.fail;
    const verdict = c.fail ? (total === 1 ? "Failed" : `Failed · ${c.fail} of ${total} checks failed`)
        : c.pass ? (total === 1 ? "Passed" : `Passed · ${total} checks`)
        : c.mixed || c.unrated ? "Inconclusive"
        : c.changed || c.superseded || c.invalid || c.excluded ? "No current findings" : "";
    return [verdict, c.changed && c.changed + " outdated"].filter(Boolean).join(" · ");
}

export function coverageLine(c: FindingCounts): string {
    return [c.untested && c.untested + (c.untested === 1 ? " file" : " files") + " without findings",
        c.unknown && c.unknown + (c.unknown === 1 ? " unknown input" : " unknown inputs")].filter(Boolean).join(" · ");
}

export const feedbackControl = codec<string>("crea-feedback", id => [id],
    args => args.length === 1 && /^[a-f0-9]{24}$/.test(args[0]) ? args[0] : null);

/** A detached read link, built solely from validated public coordinates. */
export function sessionLink(record: string, check: { conversation: string; at: number; branch?: number }): string | undefined {
    if (!/^[\w-]{22}$/.test(record) || !/^[\w-]{1,64}$/.test(check.conversation) || !Number.isSafeInteger(check.at) || check.at < 0 ||
        check.branch === undefined || !Number.isSafeInteger(check.branch) || check.branch < 0) return;
    const url = new URL(CREA_APP_URL);
    if (url.username || url.password || !["http:", "https:"].includes(url.protocol)) return;
    url.search = "testCopy=1";
    url.hash = new URLSearchParams({r: record, branch: String(check.branch), c: check.conversation, t: String(check.at)}).toString();
    return url.href.length <= 512 ? url.href : undefined;
}
