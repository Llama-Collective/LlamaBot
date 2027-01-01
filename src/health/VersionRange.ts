/**
 * Parsed version ranges beside the free text (plan §11.9 C, decision 86; flag archiveHealth). The text an author wrote
 * ("1.21+", "- 1.17+", "1.21.4-1.21.9", "Tested in 26.3") stays as it is; a range is stored beside it only when the text
 * holds exactly one clear version expression. Anything ambiguous ("Broken in 1.21+", several versions with conditions)
 * is left unparsed: a wrong range would mislead the website's filter more than no range.
 */

export type VersionRange = {
    /** The lowest version it works in ("1.21+" → "1.21"). */
    min?: string;
    /** The highest version it works in. */
    max?: string;
    /** Only this version (a bare "1.19"). */
    exact?: string;
    /** The version it was built or tested in, which says nothing of others ("Tested in 26.3"). */
    tested?: string;
    /** The section the text came from, or "manual" for an editor's explicit filter. */
    source: string;
};

/** Java Edition versions: 1.x(.y) and the year-numbered 26.x(.y) onwards. */
const VERSION = String.raw`(?:1\.\d{1,2}(?:\.\d{1,2})?|[2-9]\d\.\d{1,2}(?:\.\d{1,2})?)`;
const ANY_VERSION = new RegExp(String.raw`(?<![\d.])${VERSION}(?![\d.]*\d)`, "g");
const NEGATIVE = /\b(broken|not|except|doesn'?t|does not|won'?t|until|before|below|prior)\b/i;

const SINGLE_VERSION = new RegExp(`^${VERSION}$`);

/** The manual form accepts whole version numbers only. */
export function manualRange(mode: string, version: string, through: string): VersionRange | null {
    if (!SINGLE_VERSION.test(version) || (mode !== "range" && through)) return null;
    if (mode === "range") {
        if (!SINGLE_VERSION.test(through) || compareVersions(version, through) > 0) return null;
        return { min: version, max: through, source: "manual" };
    }
    if (mode !== "exact" && mode !== "min" && mode !== "max" && mode !== "tested") return null;
    return { [mode]: version, source: "manual" };
}

export function versionLabel(range?: VersionRange): string {
    if (range?.tested) return `tested in ${range.tested}`;
    if (range?.exact) return `${range.exact} only`;
    if (range?.min && range.max) return `${range.min} through ${range.max}`;
    if (range?.min) return `${range.min} or later`;
    if (range?.max) return `${range.max} or earlier`;
    return "no version filter";
}

function versionsIn(text: string): string[] {
    return [...text.matchAll(ANY_VERSION)].map(match => match[0]);
}

/** Splits a version into numbers; "26.3" sorts after every "1.x". */
function parts(version: string): number[] {
    return version.split(".").map(part => Number(part));
}

/** Negative when a is older than b, 0 when equal (1.21 = 1.21.0), positive when newer. */
export function compareVersions(a: string, b: string): number {
    const x = parts(a), y = parts(b);
    for (let i = 0; i < Math.max(x.length, y.length); i++) {
        const difference = (x[i] ?? 0) - (y[i] ?? 0);
        if (difference !== 0) return difference;
    }
    return 0;
}

/** The text of a record: a string, or the strings of a list. */
export function recordText(record: unknown): string {
    if (typeof record === "string") return record;
    if (Array.isArray(record)) return record.map(recordText).join("\n");
    if (record && typeof record === "object" && "title" in record) {
        const items = "items" in record ? recordText(record.items) : "";
        return [recordText(record.title), items].filter(Boolean).join("\n");
    }
    return "";
}

export function recordsText(records: Readonly<Record<string, unknown>>): string {
    return Object.values(records).map(recordText).join("\n");
}

/** The range one section's text states, or null when it does not state exactly one clearly. */
export function parseVersionRange(text: string, source: string): VersionRange | null {
    const cleaned = text.replace(/^[\s\-*[\]"']+|[\s\]"']+$/g, "").trim();
    if (!cleaned || NEGATIVE.test(cleaned)) return null;
    const versions = versionsIn(cleaned);
    const range = cleaned.match(new RegExp(String.raw`^(?:minecraft\s+|java\s+(?:edition\s+)?)?(${VERSION})\s*(?:-|–|to)\s*(${VERSION})(?:\b|$)`, "i"));
    if (range && versions.length === 2 && compareVersions(range[1], range[2]) <= 0) return { min: range[1], max: range[2], source };
    if (versions.length !== 1) return null;
    const version = versions[0];
    const escaped = version.replaceAll(".", "\\.");
    if (new RegExp(String.raw`${escaped}\s*\+|${escaped}\s+(?:and|or)\s+(?:later|above|newer|up)`, "i").test(cleaned)) return { min: version, source };
    if (new RegExp(String.raw`\b(?:tested|designed|built|made)\s+(?:in|on|for)\s+(?:minecraft\s+)?${escaped}`, "i").test(cleaned)) return { tested: version, source };
    if (new RegExp(String.raw`^(?:minecraft\s+|java\s+)?${escaped}$`, "i").test(cleaned)) return { exact: version, source };
    return null;
}

/** The sections that state versions, in the order they are trusted. */
export const VERSION_SECTIONS = ["versions", "compatibility"] as const;

/** An unrelated edit must not undo an editor's correction on republish. */
export function sameVersionText(before: Readonly<Record<string, unknown>>, after: Readonly<Record<string, unknown>>) {
    return VERSION_SECTIONS.every(key => recordText(before[key]) === recordText(after[key]));
}

/** The range an entry's records state, from the first version section that parses; null when none does. */
export function entryVersionRange(records: Readonly<Record<string, unknown>>): VersionRange | null {
    for (const section of VERSION_SECTIONS) {
        if (!(section in records)) continue;
        const parsed = parseVersionRange(recordText(records[section]), section);
        if (parsed) return parsed;
    }
    return null;
}

/** Whether the range says the design works in that version (Crea's, for "tested only on …" notes). Null when unknown. */
export function covers(range: VersionRange, version: string): boolean | null {
    if (range.exact) return compareVersions(range.exact, version) === 0;
    if (range.min === undefined && range.max === undefined) return null;
    if (range.min !== undefined && compareVersions(version, range.min) < 0) return false;
    if (range.max !== undefined && compareVersions(version, range.max) > 0) return false;
    return true;
}
