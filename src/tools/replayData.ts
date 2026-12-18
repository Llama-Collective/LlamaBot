/**
 * Replays a copy of a bot data directory (one holding `config/`) without Discord, GitHub or model calls, and
 * reports every file that would not load or would not be written back byte-identically. Read-only: it never
 * writes inside the copy. Run before each refactor step reaches staging:
 *
 *     npx tsx src/tools/replayData.ts /path/to/copy
 */
import fs from 'fs/promises';
import path from 'path';

type Kind = 'guild-config' | 'submission' | 'revision' | 'repository-config' | 'other-json';

interface Finding { readonly file: string; readonly kind: Kind; readonly problem: string }

/** Which store owns a file, by its place in the layout (`config/<guild>/...`). */
function kindOf(relative: string): Kind {
    const parts = relative.split(path.sep);
    if (parts.length === 3 && parts[2] === 'config.json' && /^\d+$/.test(parts[1])) return 'guild-config';
    if (parts.length === 5 && parts[2] === 'submissions' && parts[4] === 'submission.json') return 'submission';
    if (parts.length === 6 && parts[2] === 'submissions' && parts[4] === 'revisions') return 'revision';
    if (parts.length === 4 && parts[2] === 'archive' && parts[3] === 'config.json') return 'repository-config';
    return 'other-json';
}

/** What `ConfigManager.saveConfig` writes for the parsed document. */
function configManagerBytes(parsed: Record<string, unknown>): string {
    return JSON.stringify(Object.fromEntries(Object.entries(parsed)), null, 2);
}

async function* jsonFiles(dir: string): AsyncGenerator<string> {
    for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
        if (entry.name === '.git' || entry.name === 'node_modules') continue;
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) yield* jsonFiles(full);
        else if (entry.isFile() && entry.name.endsWith('.json')) yield full;
    }
}

export async function replay(root: string): Promise<{ readonly counts: Readonly<Record<Kind, number>>; readonly findings: readonly Finding[] }> {
    const counts: Record<Kind, number> = { 'guild-config': 0, submission: 0, revision: 0, 'repository-config': 0, 'other-json': 0 };
    const findings: Finding[] = [];
    const configRoot = path.join(root, 'config');
    for await (const file of jsonFiles(configRoot)) {
        const relative = path.relative(root, file), kind = kindOf(relative);
        counts[kind]++;
        const text = await fs.readFile(file, 'utf-8');
        let parsed: unknown;
        try { parsed = JSON.parse(text); }
        catch (error) { findings.push({ file: relative, kind, problem: `does not parse: ${(error as Error).message}` }); continue; }
        const managed = kind === 'guild-config' || kind === 'submission' || kind === 'repository-config';
        if (!managed) continue;
        if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
            findings.push({ file: relative, kind, problem: 'is not a JSON object' });
            continue;
        }
        const written = configManagerBytes(parsed as Record<string, unknown>);
        if (written !== text) {
            let at = 0;
            while (at < written.length && written[at] === text[at]) at++;
            findings.push({ file: relative, kind, problem: `would be rewritten differently from byte ${at} (stored ${text.length} bytes, written ${written.length})` });
        }
    }
    return { counts, findings };
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname)) {
    const root = process.argv[2];
    if (!root) { console.error('usage: replayData.ts <copy of the bot directory, holding config/>'); process.exit(2); }
    const { counts, findings } = await replay(path.resolve(root));
    console.log(JSON.stringify({ counts, findings: findings.length }));
    const byProblem = new Map<string, number>();
    for (const finding of findings) {
        const key = `${finding.kind}: ${finding.problem.replace(/\d+/g, 'N')}`;
        byProblem.set(key, (byProblem.get(key) ?? 0) + 1);
    }
    for (const [problem, n] of byProblem) console.log(`${n}\t${problem}`);
    for (const finding of findings.slice(0, 20)) console.log(`  ${finding.file}: ${finding.problem}`);
    process.exit(findings.length === 0 ? 0 : 1);
}
