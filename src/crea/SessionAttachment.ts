/**
 * Descriptive metadata from a saved Crea session. The archive owns the simulation and all replay validation.
 * LlamaBot reads the three JSON manifests and optional test counts only. No scripts or assistant data.
 * See Crea app/flux2/archive/{container,zipLayout}.ts and app/testing/archive.ts.
 */
type Totals = { passed: number; failed: number; errors: number; cancelled: number; incomplete: number };
type SavedTests = { batches: number; fixtures: number; unfinishedBatches: number; results?: Totals };

export type CreaSessionMetadata = {
    /** Folder relative to the uploaded ZIP. A stand-alone session uses ".". */
    path: string;
    containerVersion: number;
    inputVersion?: number;
    appVersion?: string;
    shape: "Light" | "Sparse" | "Full";
    timelines: number;
    maxTick: number;
    scriptFiles: number;
    schematics: number;
    tests?: SavedTests;
};

export type ReadZipJson = (name: string, limit: number) => Promise<unknown>;

const SHAPES = ["Light", "Sparse", "Full"] as const;
const MIB = 1024 * 1024;
const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);
const whole = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
const release = (value: unknown): value is string => typeof value === "string" && /^v?\d+(?:\.\d+){1,4}(?:[-+][a-z0-9.+-]+)?$/i.test(value) && value.length <= 48;

function count(value: unknown): number | null {
    const numeric = typeof value === "string" && /^\d{1,16}$/.test(value) ? Number(value) : value;
    return whole(numeric) ? numeric : null;
}

const OUTCOMES = new Map<string, keyof Totals>([
    ["passed", "passed"], ["assertion-failed", "failed"], ["script-failed", "failed"],
    ["execution-error", "errors"], ["invalid-configuration", "errors"], ["cancelled", "cancelled"], ["incomplete", "incomplete"],
]);

/** Crea stores counters as decimal strings. Omit inconsistent or unknown results instead of reporting a false pass. */
function totalsOf(batches: unknown[]): Totals | undefined {
    const totals: Totals = { passed: 0, failed: 0, errors: 0, cancelled: 0, incomplete: 0 };
    let total = 0;
    for (const batch of batches) {
        if (!record(batch) || !Array.isArray(batch.counts) || !record(batch.results)) return undefined;
        const seen = new Set<string>();
        let sum = 0;
        for (const row of batch.counts) {
            if (!Array.isArray(row) || row.length !== 2 || typeof row[0] !== "string" || seen.has(row[0])) return undefined;
            const outcome = OUTCOMES.get(row[0]), n = count(row[1]);
            if (!outcome || n === null) return undefined;
            seen.add(row[0]);
            totals[outcome] += n;
            sum += n;
        }
        if (sum !== count(batch.results.size)) return undefined;
        total += sum;
        if (!Number.isSafeInteger(total)) return undefined;
    }
    return total ? totals : undefined;
}

function savedTests(data: unknown): SavedTests | undefined {
    if (!record(data) || !Array.isArray(data.batches) || !Array.isArray(data.fixtures)) return undefined;
    const results = totalsOf(data.batches);
    return {
        fixtures: data.fixtures.length, batches: data.batches.length,
        unfinishedBatches: data.batches.filter(batch => record(batch) && batch.state !== "completed").length,
        ...(results && { results }),
    };
}

/** Admit a real session layout by content, independently of the ZIP name or its MIME type. */
export async function readCreaSession(path: string, prefix: string, names: ReadonlySet<string>, read: ReadZipJson): Promise<CreaSessionMetadata | null> {
    const has = (name: string) => names.has(prefix + name);
    if (!["manifest.json", "session.json", "timelines/manifest.json", "world/initial.bin"].every(has)) return null;
    const index = await read(prefix + "manifest.json", 16 * MIB);
    if (!record(index) || index.format !== "crea-session" || !whole(index.version) || !Array.isArray(index.members)) return null;
    const member = (name: string, file: string) => (index.members as unknown[]).find(row =>
        record(row) && row.name === name && Array.isArray(row.paths) && row.paths.includes(file));
    const session = member("session", "session.json");
    if (!record(session) || !member("tree", "timelines/manifest.json")) return null;
    const body = await read(prefix + "session.json", 4 * MIB);
    if (!record(body) || !whole(body.shape) || !SHAPES[body.shape] || !record(body.durable) || !Array.isArray(body.durable.frontier)) return null;
    const tree = await read(prefix + "timelines/manifest.json", 4 * MIB);
    if (!record(tree) || !Array.isArray(tree.branches) || !tree.branches.length) return null;
    const remaining = new Set<unknown>(tree.branches);
    if (remaining.size !== tree.branches.length || remaining.size !== body.durable.frontier.length) return null;
    let maxTick = 0;
    for (const row of body.durable.frontier) {
        if (!Array.isArray(row) || !whole(row[0]) || !whole(row[1]) || !remaining.delete(row[0]) ||
            !has(`timelines/${row[0]}/manifest.json`) || !has(`timelines/${row[0]}/inputs.json`)) return null;
        maxTick = Math.max(maxTick, row[1]);
    }
    let scriptFiles = 0, schematics = 0;
    for (const name of names) {
        if (!name.startsWith(prefix)) continue;
        const local = name.slice(prefix.length);
        if (/^scripts\/(?:shared-sources\/[^/]+\.(?:ts|json)|.+\.(?:tsx?|m?js))$/i.test(local)) scriptFiles++;
        if (/^schematics\/[^/]+\.(?:schem|schematic|litematic|nbt|bin)$/i.test(local)) schematics++;
    }
    const tests = has("tests/manifest.json") ? savedTests(await read(prefix + "tests/manifest.json", 8 * MIB)) : undefined;
    return {
        path, containerVersion: index.version, ...(whole(session.schemaVersion) && { inputVersion: session.schemaVersion }),
        ...(release(body.appVersion) && { appVersion: body.appVersion }), shape: SHAPES[body.shape], timelines: tree.branches.length,
        maxTick, scriptFiles, schematics, ...(tests && { tests }),
    };
}

const amount = (n: number, label: string, plural = label + "s") => `${n.toLocaleString("en-US")} ${n === 1 ? label : plural}`;

/** Deliberately omit filenames inside the archive, arbitrary labels, source text and result messages. */
export function sessionDescription(session: CreaSessionMetadata, compact = false, includeApp = true): string {
    const parts = [
        ...(includeApp ? [release(session.appVersion) ? `Crea ${session.appVersion}` : "Crea session"] : []), session.shape,
        amount(session.timelines, "timeline"), `up to tick ${session.maxTick.toLocaleString("en-US")}`,
    ];
    const tests = session.tests;
    if (!compact && session.schematics) parts.push(amount(session.schematics, "embedded schematic"));
    if (session.scriptFiles) parts.push(amount(session.scriptFiles, "script file"));
    if (tests) {
        if (!compact && tests.fixtures) parts.push(amount(tests.fixtures, "fixture"));
        if (tests.batches) parts.push(amount(tests.batches, "test batch", "test batches"));
        if (tests.unfinishedBatches) parts.push(`${tests.unfinishedBatches} unfinished`);
        const results = tests.results;
        if (results) {
            const counts = Object.entries(results).filter(([, n]) => n > 0).map(([name, n]) =>
                `${n.toLocaleString("en-US")} ${name === "errors" && n === 1 ? "error" : name}`);
            if (counts.length) parts.push(`saved results ${counts.join(", ")}`);
        }
    }
    return parts.join(" · ");
}

export function sessionSummary(sessions: readonly CreaSessionMetadata[], compact = false, includeApp = true): string {
    if (sessions.length === 1) return sessionDescription(sessions[0], compact, includeApp);
    const total = sessions.reduce((n, session) => n + session.timelines, 0);
    const scripts = sessions.reduce((n, session) => n + session.scriptFiles, 0);
    const batches = sessions.reduce((n, session) => n + (session.tests?.batches ?? 0), 0);
    return [amount(sessions.length, "Crea session"), amount(total, "timeline"),
        ...(scripts ? [amount(scripts, "script file")] : []), ...(batches ? [amount(batches, "test batch", "test batches")] : [])].join(" · ");
}

/** A ZIP can contain both saved sessions and world downloads. Show each upload only once. */
export function sessionFileText(file: { creaSessions?: CreaSessionMetadata[]; wdls?: readonly unknown[] }, compact = false, includeApp = true): string {
    if (!file.creaSessions?.length) return "";
    const worlds = file.wdls?.length ?? 0;
    return sessionSummary(file.creaSessions, compact, includeApp) + (worlds ? ` · also ${amount(worlds, "world download")}` : "");
}
