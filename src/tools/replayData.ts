/**
 * Replays a copy of a bot data directory (one holding `config/`) without Discord, GitHub or model calls, and
 * reports every file that would not load, would not be written back byte-identically, or holds a value its Config
 * does not accept. It writes nothing inside the copy, except that an unreadable file gets a copy beside it, as the
 * bot itself would make. Run before each refactor step reaches staging:
 *
 *     npx tsx src/tools/replayData.ts /path/to/copy
 */
import fs from 'fs/promises';
import path from 'path';
import { Config, ConfigManager } from '../config/ConfigManager.js';
import { GuildConfigs } from '../config/GuildConfigs.js';
import { RepositoryConfigs } from '../archive/RepositoryConfigs.js';
import { SubmissionConfigs } from '../submissions/SubmissionConfigs.js';
import { TESTING_FOLDER } from '../crea/TestingFolder.js';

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

const CONFIGS: Readonly<Partial<Record<Kind, readonly Config<unknown>[]>>> = {
    'guild-config': Object.values(GuildConfigs),
    submission: Object.values(SubmissionConfigs),
    'repository-config': Object.values(RepositoryConfigs),
};

/** What `ConfigManager.saveConfig` writes for the parsed document (an oracle independent of ConfigManager). */
function configManagerBytes(parsed: Record<string, unknown>): string {
    return JSON.stringify(Object.fromEntries(Object.entries(parsed)), null, 2);
}

/** Walk only bot-owned files. Crea's private test records can outlive a deleted submission. */
async function* botFiles(dir: string): AsyncGenerator<string> {
    for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
        if (entry.name === '.git' || entry.name === 'node_modules' || entry.name === TESTING_FOLDER) continue;
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) yield* botFiles(full);
        else if (entry.isFile()) yield full;
    }
}

export async function strayFiles(dir: string): Promise<string[]> {
    const found: string[] = [];
    for await (const file of botFiles(dir)) {
        const relative = path.relative(dir, file);
        if (/\.tmp-|\.part$|\.unreadable-/.test(relative)) found.push(relative);
    }
    return found;
}

export async function replay(root: string): Promise<{ readonly counts: Readonly<Record<Kind, number>>; readonly findings: readonly Finding[]; readonly unknownKeys: ReadonlyMap<string, number> }> {
    const unknownKeys = new Map<string, number>();
    const counts: Record<Kind, number> = { 'guild-config': 0, submission: 0, revision: 0, 'repository-config': 0, 'other-json': 0 };
    const findings: Finding[] = [];
    const configRoot = path.join(root, 'config');
    for await (const file of botFiles(configRoot)) {
        if (!file.endsWith('.json')) continue;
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
        const configs = CONFIGS[kind] ?? [];
        const manager = await new ConfigManager(relative).loadConfig();
        const unreadable = manager.getUnreadableReason();
        if (unreadable !== null) findings.push({ file: relative, kind, problem: `ConfigManager: the file ${unreadable}` });
        else if (manager.needsSave()) findings.push({ file: relative, kind, problem: 'ConfigManager would rewrite it after loading' });
        for (const key of manager.rejectedKeys(configs)) findings.push({ file: relative, kind, problem: `value of ${key} is not accepted by its Config` });
        const named = new Set(configs.map(config => config.id));
        for (const key of Object.keys(parsed as object)) {
            if (!named.has(key)) unknownKeys.set(`${kind}: ${key}`, (unknownKeys.get(`${kind}: ${key}`) ?? 0) + 1);
        }
    }
    return { counts, findings, unknownKeys };
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname)) {
    const root = process.argv[2];
    if (!root) { console.error('usage: replayData.ts <copy of the bot directory, holding config/>'); process.exit(2); }
    const resolved = path.resolve(root);
    process.chdir(resolved); // ConfigManager confines paths to the working directory, as the bot runs.
    const { counts, findings, unknownKeys } = await replay(resolved);
    console.log(JSON.stringify({ counts, findings: findings.length }));
    for (const [key, n] of unknownKeys) console.log(`kept, named by no Config: ${key} (${n} files)`);
    const byProblem = new Map<string, number>();
    for (const finding of findings) {
        const key = `${finding.kind}: ${finding.problem.replace(/\d+/g, 'N')}`;
        byProblem.set(key, (byProblem.get(key) ?? 0) + 1);
    }
    for (const [problem, n] of byProblem) console.log(`${n}\t${problem}`);
    for (const finding of findings.slice(0, 20)) console.log(`  ${finding.file}: ${finding.problem}`);
    process.exit(findings.length === 0 ? 0 : 1);
}
