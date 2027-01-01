import fs from 'fs/promises';
import Path from 'path';
import { spawn } from 'child_process';
import yauzl from 'yauzl';
import { WorkQueue } from './WorkQueue.js';
import { parseNbtWithLimit } from './attachments/NbtMetadata.js';
import type { CreaSessionMetadata } from '../crea/SessionAttachment.js';
import { readDirectory, sessionsInDirectory } from './attachments/ZipDirectory.js';
import { ArchiveBudget, ArchiveLimit, MAX_LEVEL_DAT_BYTES, MAX_WORLD_ENTRIES, checkedEntries, memberBytes, readMember,
    type ExtractionBudget } from './attachments/ArchiveBudget.js';
import { managedFile, privateDirectory, removePrivateDirectory, safeJoinPath, safeWorkspacePath } from './SafePath.js';

const inspections = new WorkQueue();
const optimizations = new WorkQueue();
const MC_SELECTOR_TIMEOUT_MS = 5 * 60 * 1000;

const ARTIFICIAL_BLOCKS = [
    "slime_block",
    "sponge",
    "netherite_block",
    "powered_rail",
    "note_block",
    "detector_rail",
    "piston",
    "iron_block",
    "diamond_block",
    "emerald_block",
    "beacon",
    "activator_rail",
    "redstone_lamp",
    "redstone_block",
    "enchanting_table",
    "anvil",
    "chipped_anvil",
    "damaged_anvil",
    "comparator",
    "trapped_chest",
    "daylight_detector",
    "quartz_block",
    "quartz_pillar",
    "chiseled_quartz_block",
    "iron_trapdoor",
    "coal_block",
    "shulker_box",
    "observer",
    "white_concrete",
    "orange_concrete",
    "magenta_concrete",
    "light_blue_concrete",
    "yellow_concrete",
    "lime_concrete",
    "pink_concrete",
    "gray_concrete",
    "light_gray_concrete",
    "cyan_concrete",
    "purple_concrete",
    "blue_concrete",
    "brown_concrete",
    "green_concrete",
    "red_concrete",
    "black_concrete",
    "white_concrete_powder",
    "orange_concrete_powder",
    "light_blue_concrete_powder",
    "yellow_concrete_powder",
    "lime_concrete_powder",
    "pink_concrete_powder",
    "gray_concrete_powder",
    "light_gray_concrete_powder",
    "cyan_concrete_powder",
    "purple_concrete_powder",
    "blue_concrete_powder",
    "brown_concrete_powder",
    "green_concrete_powder",
    "red_concrete_powder",
    "black_concrete_powder",
    "dragon_egg",
    "honey_block",
    "white_stained_glass",
    "orange_stained_glass",
    "magenta_stained_glass",
    "light_blue_stained_glass",
    "yellow_stained_glass",
    "lime_stained_glass",
    "pink_stained_glass",
    "gray_stained_glass",
    "light_gray_stained_glass",
    "cyan_stained_glass",
    "purple_stained_glass",
    "blue_stained_glass",
    "brown_stained_glass",
    "green_stained_glass",
    "red_stained_glass",
    "black_stained_glass",
    "tinted_glass",
    "orange_stained_glass_pane",
    "magenta_stained_glass_pane",
    "light_blue_stained_glass_pane",
    "lime_stained_glass_pane",
    "pink_stained_glass_pane",
    "gray_stained_glass_pane",
    "light_gray_stained_glass_pane",
    "cyan_stained_glass_pane",
    "purple_stained_glass_pane",
    "blue_stained_glass_pane",
    "brown_stained_glass_pane",
    "green_stained_glass_pane",
    "red_stained_glass_pane",
    "black_stained_glass_pane",
    "nether_portal",
    "conduit",
    "honeycomb_block",
    "hopper",
    "waxed_copper_block",
    "waxed_cut_copper",
    "waxed_cut_copper_slab",
    "waxed_cut_copper_stairs",
    "waxed_exposed_copper",
    "waxed_exposed_cut_copper",
    "waxed_exposed_cut_copper_slab",
    "waxed_exposed_cut_copper_stairs",
    "waxed_weathered_copper",
    "waxed_weathered_cut_copper",
    "waxed_weathered_cut_copper_slab",
    "waxed_weathered_cut_copper_stairs",
    "waxed_oxidized_copper",
    "waxed_oxidized_cut_copper",
    "waxed_oxidized_cut_copper_slab",
    "waxed_oxidized_cut_copper_stairs",
    "copper_block",
    "cut_copper",
    "cut_copper_slab",
    "cut_copper_stairs",
    "exposed_copper",
    "exposed_cut_copper",
    "exposed_cut_copper_slab",
    "exposed_cut_copper_stairs",
    "weathered_copper",
    "weathered_cut_copper",
    "weathered_cut_copper_slab",
    "weathered_cut_copper_stairs",
    "oxidized_copper",
    "oxidized_cut_copper",
    "oxidized_cut_copper_slab",
    "oxidized_cut_copper_stairs",
    "target",
    "repeater",
    "sticky_piston",
    "redstone_torch",
    "redstone_wire",
    "redstone_wall_torch",
    "dispenser",
    "dropper",
    "crafter"
];

const MC_SELECTOR_QUERY = `InhabitedTime = 0 AND !(Palette intersects "${ARTIFICIAL_BLOCKS.join(',')}")`;
const MC_SELECTOR_JAR = safeJoinPath(process.cwd(), 'java', 'mcaselector-2.9.jar');

export type WorldMetadata = {
    path: string; // always relative to root zip; nested zips separated by '/'
    version?: string;
    levelName?: string;
    error?: string;
};

type ZipSource = { zipPath?: string; buffer?: Buffer };

type ArchiveContext = {
    relPath: string;           // '' for root, 'foo.zip', 'foo.zip/bar.zip', etc.
    extractDir: string;        // directory containing extracted contents
    zipOutputPath?: string;    // where to write the zipped file for this archive inside its parent; undefined for root
};

/**
 * Optimize a WDL zip: extract (including nested zips), analyze worlds, run MCSelector on each world, and repackage.
 * Returns metadata for all worlds with paths relative to the input zip.
 */
export async function optimizeWorldsInZip(zipPath: string, tempDir: string): Promise<{ zipPath: string; worlds: WorldMetadata[] }> {
    return optimizations.run(async () => {
        const source = safeWorkspacePath(zipPath);
        const root = await privateDirectory(tempDir, 'world-');
        const output = safeJoinPath(tempDir, 'optimized.zip');
        try {
            if (await managedFile(output)) throw new Error('World output already exists');
            await fs.access(MC_SELECTOR_JAR);
            const space = await fs.statfs(root);
            // Leave space for repacking and for the other services on this volume.
            const available = Math.floor((space.bavail * space.bsize - 512 * 1024 * 1024) / 3);
            if (available <= 0) throw new ArchiveLimit('Insufficient space for world optimization');
            const budget = new ArchiveBudget(true, { remainingBytes: available, perEntryLimit: available });
            const contexts: ArchiveContext[] = [];
            await extractArchive(source, '', 0, root, budget, contexts);
            const worlds = await analyzeExtractedWorlds(contexts, budget);
            if (!worlds.length) throw new Error('No Minecraft world folders found');
            await optimizeWorlds(worlds, contexts);
            const packed = safeJoinPath(root, 'packed.zip');
            await repackageArchives(contexts, packed);
            await fs.link(packed, output); // Only publish a complete result, never replace another job's output.
            return { zipPath: output, worlds: orderWorlds(worlds) };
        } finally {
            await removePrivateDirectory(root);
        }
    });
}

/**
 * Analyze a WDL zip (file path or buffer) without writing to disk. Returns metadata with paths relative to the zip root.
 */
export async function findWorldsInZip(zipSource: string | Buffer, budget?: ExtractionBudget): Promise<WorldMetadata[]> {
    return (await inspectAttachmentZip(zipSource, budget)).worlds;
}

export type ZipContents = { worlds: WorldMetadata[]; sessions: CreaSessionMetadata[] };

/** Inspect a ZIP once for both attachment types, independently of the original file name. */
export async function inspectAttachmentZip(zipSource: string | Buffer, budget?: ExtractionBudget): Promise<ZipContents> {
    return inspections.run(async () => {
        const source = typeof zipSource === 'string' ? { zipPath: safeWorkspacePath(zipSource) } : { buffer: zipSource };
        const found: ZipContents = { worlds: [], sessions: [] };
        await analyzeZipRecursive(source, '', new ArchiveBudget(false, budget), found);
        return { worlds: orderWorlds(found.worlds), sessions: found.sessions };
    });
}

// All roots here are new, private and owned by this one call. Never materialize
// a link, permission bit, special file or user-provided scratch directory name.
async function extractArchive(source: string, relPath: string, depth: number, root: string,
    budget: ArchiveBudget, contexts: ArchiveContext[]): Promise<void> {
    const zip = await openZipSource({ zipPath: source });
    try {
        const extractDir = safeJoinPath(root, String(contexts.length));
        await fs.mkdir(extractDir);
        contexts.push({ relPath, extractDir, zipOutputPath: depth ? source : undefined });
        for await (const { name, entry } of checkedEntries(zip, budget, depth)) {
            const target = safeJoinPath(extractDir, name);
            await fs.mkdir(Path.dirname(target), { recursive: true });
            const level = Path.posix.basename(name).toLowerCase() === 'level.dat';
            if (level) budget.world();
            await fs.writeFile(target, memberBytes(zip, entry, budget, level ? MAX_LEVEL_DAT_BYTES : undefined),
                { flag: 'wx', mode: 0o600 });
            if (name.toLowerCase().endsWith('.zip')) {
                await extractArchive(target, combineRelPath(relPath, name), depth + 1, root, budget, contexts);
            }
        }
    } finally {
        zip.close();
    }
}

// -------- Analysis over extracted data --------

async function analyzeExtractedWorlds(contexts: ArchiveContext[], budget: ArchiveBudget): Promise<WorldMetadata[]> {
    const worlds: WorldMetadata[] = [];
    for (const ctx of contexts) {
        const worldDirs = await findWorldFolders(ctx.extractDir);
        for (const dir of worldDirs) {
            const relInside = Path.relative(ctx.extractDir, dir).split(Path.sep).join(Path.posix.sep) || '.';
            const worldPath = ctx.relPath ? `${ctx.relPath}/${relInside}` : relInside;
            const meta = await parseWorldMetadataFromDisk(dir, worldPath, budget);
            worlds.push(meta);
        }
    }
    return worlds;
}

async function parseWorldMetadataFromDisk(worldDir: string, relativePath: string, budget: ArchiveBudget): Promise<WorldMetadata> {
    const meta: WorldMetadata = { path: relativePath };
    const levelDatPath = safeJoinPath(worldDir, 'level.dat');
    try {
        const stats = await fs.stat(levelDatPath);
        if (stats.size > MAX_LEVEL_DAT_BYTES) {
            meta.error = `level.dat exceeds size limit (${stats.size} bytes)`;
            return meta;
        }
        const buffer = await fs.readFile(levelDatPath);
        return await parseWorldMetadataFromBuffer(relativePath, buffer, budget);
    } catch (error) {
        if (error instanceof ArchiveLimit) throw error;
        meta.error = 'Failed to parse level.dat';
        return meta;
    }
}

async function parseWorldMetadataFromBuffer(worldPath: string, buffer: Buffer, budget: ArchiveBudget): Promise<WorldMetadata> {
    const meta: WorldMetadata = { path: worldPath };
    try {
        const data = await parseNbtWithLimit(buffer, budget.levelLimit, budget);
        const version = data.get('Data.Version.Name'), level = data.get('Data.LevelName');
        if (typeof version === 'string' && version.trim()) meta.version = version;
        else meta.error = 'Invalid version';
        if (typeof level === 'string' && level.trim()) meta.levelName = level;
    } catch (error) {
        if (error instanceof ArchiveLimit) throw error;
        meta.error = 'Failed to parse level.dat';
    }
    return meta;
}

// -------- Optimization --------
async function optimizeWorlds(worlds: WorldMetadata[], contexts: ArchiveContext[]): Promise<void> {
    const worldPathsByRelative = new Map<string, string>(); // relative -> absolute world dir
    for (const ctx of contexts) {
        const worldDirs = await findWorldFolders(ctx.extractDir);
        for (const dir of worldDirs) {
            const relInside = Path.relative(ctx.extractDir, dir).split(Path.sep).join(Path.posix.sep) || '.';
            const key = ctx.relPath ? `${ctx.relPath}/${relInside}` : relInside;
            worldPathsByRelative.set(key, dir);
        }
    }

    // A single Java process at a time. Never delete the scratch tree while a worker is using it.
    const deadline = Date.now() + MC_SELECTOR_TIMEOUT_MS;
    for (const world of worlds) {
        const folder = worldPathsByRelative.get(world.path);
        if (folder) await optimizeWorld(folder, deadline);
    }
}

async function optimizeWorld(worldDir: string, deadline: number): Promise<void> {
    // New wdl formats (26.1+) have a "dimensions" folder instead of separate DIM-1/DIM1 folders
    const dimensionsPath = safeJoinPath(worldDir, 'dimensions', 'minecraft');
    const hasDimensionsFolder = await fs.stat(dimensionsPath).then((s) => s.isDirectory()).catch(() => false);
    if (hasDimensionsFolder) {
        for (const dim of ['overworld', 'the_nether', 'the_end']) {
            const dimPath = safeJoinPath(dimensionsPath, dim);
            const stat = await fs.stat(dimPath).catch(() => null);
            if (stat && stat.isDirectory()) {
                await runMcSelector(dimPath, deadline);
            }
        }
    }

    // Legacy handling
    // If there is a region folder, run it on world root
    const regionPath = safeJoinPath(worldDir, 'region');
    const hasRegion = await fs.stat(regionPath).then((s) => s.isDirectory()).catch(() => false);
    if (hasRegion) {
        await runMcSelector(worldDir, deadline);
    }

    // if DIM-1, or DIM1 folder, run runMcSelector on those as well (legacy)
    for (const dim of ['DIM-1', 'DIM1']) {
        const dimPath = safeJoinPath(worldDir, dim);
        const stat = await fs.stat(dimPath).catch(() => null);
        if (stat && stat.isDirectory()) {
            await runMcSelector(dimPath, deadline);
        }
    }



    const pathsToKeep = [
        'region',
        'level.dat',
        'DIM-1',
        'DIM1',
        'dimensions',
        'icon.png',
        'entities'
    ]

    const entries = await fs.readdir(worldDir, { withFileTypes: true });
    for (const entry of entries) {
        if (!pathsToKeep.includes(entry.name)) {
            const targetPath = safeJoinPath(worldDir, entry.name);
            await fs.rm(targetPath, { recursive: true, force: true }).catch(() => null);
        }
    }
}

async function runMcSelector(worldPath: string, deadline: number): Promise<void> {
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw new ArchiveLimit('World optimization timed out');
    return new Promise((resolve, reject) => {
        const args = ['-Xmx512m', '-XX:ActiveProcessorCount=2', '-jar', MC_SELECTOR_JAR, '--mode', 'delete', '--query', MC_SELECTOR_QUERY, '--world', Path.resolve(worldPath)];
        const proc = spawn('java', args, { stdio: ['ignore', 'pipe', 'pipe'] });

        let stderr = '';
        let stdout = '';
        let timedOut = false;
        const timer = setTimeout(() => {
            timedOut = true;
            proc.kill('SIGKILL');
        }, remaining);

        proc.stdout.on('data', (data) => { if (stdout.length < 4096) stdout += data.toString().slice(0, 4096); });
        proc.stderr.on('data', (data) => { if (stderr.length < 4096) stderr += data.toString().slice(0, 4096); });
        proc.on('error', (error) => { clearTimeout(timer); reject(error); });
        proc.on('close', (code) => {
            clearTimeout(timer);
            if (timedOut) return reject(new Error(`Failed to optimize world at ${worldPath}: MCSelector timed out after ${MC_SELECTOR_TIMEOUT_MS}ms`));
            if (code === 0) return resolve();
            const message = stderr.trim() || stdout.trim() || `java exited with code ${code ?? 'unknown'}`;
            reject(new Error(`Failed to optimize world at ${worldPath}: ${message}`));
        });
    });
}

// -------- Repackaging --------

async function repackageArchives(contexts: ArchiveContext[], outputZipPath: string): Promise<void> {
    // Rezip nested archives first (deepest first), then root
    const depth = (relPath: string) => (relPath === '' ? 0 : relPath.split('/').length);
    const sorted = [...contexts].sort((a, b) => depth(b.relPath) - depth(a.relPath));
    for (const ctx of sorted) {
        const targetZip = ctx.relPath === '' ? outputZipPath : ctx.zipOutputPath;
        if (!targetZip) continue;
        await createZipFromDirectory(ctx.extractDir, targetZip);
    }
}

async function createZipFromDirectory(rootDir: string, outputZipPath: string): Promise<void> {
    const rootResolved = Path.resolve(rootDir);
    await fs.rm(outputZipPath, { force: true });

    try {
        const zipped = await tryZipBinary(rootResolved, outputZipPath);
        if (!zipped) {
            throw new Error('Unable to create zip: "zip" binary not available in PATH.');
        }
    } catch (error) {
        await fs.rm(outputZipPath, { force: true }).catch(() => undefined);
        throw error;
    }
}

async function tryZipBinary(cwd: string, outputZipPath: string): Promise<boolean> {
    return new Promise((resolve, reject) => {
        const args = ['-rqy', outputZipPath, '.'];
        const proc = spawn('zip', args, { cwd, timeout: 120_000, killSignal: 'SIGKILL' });
        let stderr = '';
        let stdout = '';
        let handled = false;

        const finish = (fn: () => void) => {
            if (handled) return;
            handled = true;
            fn();
        };

        proc.stdout.on('data', (data) => { if (stdout.length < 4096) stdout += data.toString().slice(0, 4096); });
        proc.stderr.on('data', (data) => { if (stderr.length < 4096) stderr += data.toString().slice(0, 4096); });
        proc.on('error', (error: NodeJS.ErrnoException) => {
            if (error.code === 'ENOENT') return finish(() => resolve(false));
            finish(() => reject(error));
        });
        proc.on('close', (code) => {
            if (code === 0) return finish(() => resolve(true));
            const msg = stderr.trim() || stdout.trim() || `zip exited with code ${code ?? 'unknown'}`;
            finish(() => reject(new Error(msg)));
        });
    });
}

// -------- Read-only analysis (no writes) --------

async function analyzeZipRecursive(source: ZipSource, relPath: string, budget: ArchiveBudget, found: ZipContents, depth = 0): Promise<void> {
    const zip = await openZipSource(source);
    try {
        const directory = await readDirectory(zip, budget, depth);
        const { sessions, prefixes } = await sessionsInDirectory(directory, relPath, budget, async (name, limit) => {
            const entry = directory.documents.get(name);
            if (!entry || entry.uncompressedSize > Math.min(limit, budget.jsonBytes, budget.perEntryLimit, budget.remainingBytes)
                || entry.compressedSize > limit + 65536) return null;
            budget.jsonBytes -= entry.uncompressedSize;
            try {
                const bytes = await readMember(zip, entry, budget, limit);
                return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
            } catch (error) {
                if (error instanceof ArchiveLimit) throw error;
                return null;
            }
        });
        if (!sessions.length && zip.entryCount > MAX_WORLD_ENTRIES) throw new ArchiveLimit('ZIP contains too many entries');
        found.sessions.push(...sessions);
        for (const [name, entry] of directory.payloads) {
            // Session artifacts belong to their containing session.
            if (prefixes.some(prefix => name.startsWith(prefix))) continue;
            if (Path.posix.basename(name).toLowerCase() === "level.dat") {
                budget.world();
                const buffer = await readMember(zip, entry, budget, MAX_LEVEL_DAT_BYTES);
                const dir = Path.posix.dirname(name);
                found.worlds.push(await parseWorldMetadataFromBuffer(relPath ? `${relPath}/${dir}` : dir, buffer, budget));
            } else {
                const buffer = await readMember(zip, entry, budget);
                await analyzeZipRecursive({ buffer }, combineRelPath(relPath, name), budget, found, depth + 1);
            }
        }
    } finally {
        zip.close();
    }
}

// -------- Shared helpers --------

function combineRelPath(parent: string, child: string): string {
    const cleanChild = child.replace(/\/$/, '');
    return parent ? `${parent}/${cleanChild}` : cleanChild;
}

function orderWorlds(worlds: WorldMetadata[]): WorldMetadata[] {
    const depth = (path: string) => (path === '' ? 0 : path.split('/').length);
    return [...worlds].sort((a, b) => {
        const da = depth(a.path);
        const db = depth(b.path);
        if (da !== db) return da - db;
        return a.path.localeCompare(b.path);
    });
}

async function openZipSource(source: ZipSource): Promise<yauzl.ZipFile> {
    const options = { lazyEntries: true, validateEntrySizes: true, autoClose: false, strictFileNames: true } as const;
    if (source.zipPath) {
        if (!await managedFile(source.zipPath)) throw new Error('Missing ZIP');
        return new Promise((resolve, reject) => {
            yauzl.open(source.zipPath as string, options, (err, zipfile) => {
                if (err || !zipfile) return reject(err ?? new Error('Unable to open zip file'));
                resolve(zipfile);
            });
        });
    }

    if (source.buffer) {
        return new Promise((resolve, reject) => {
            yauzl.fromBuffer(source.buffer as Buffer, options, (err, zipfile) => {
                if (err || !zipfile) return reject(err ?? new Error('Unable to open zip buffer'));
                resolve(zipfile);
            });
        });
    }

    return Promise.reject(new Error('No zip source provided'));
}

async function findWorldFolders(root: string): Promise<string[]> {
    const rootResolved = Path.resolve(root);
    const pending: string[] = [rootResolved];
    const worlds: string[] = [];

    while (pending.length > 0) {
        const dir = pending.pop() as string;
        const entries = await fs.readdir(dir, { withFileTypes: true });
        const hasLevelDat = entries.some((entry) => entry.isFile() && entry.name.toLowerCase() === 'level.dat');
        if (hasLevelDat) {
            worlds.push(dir);
            continue;
        }

        for (const entry of entries) {
            if (entry.isDirectory()) {
                pending.push(safeJoinPath(dir, entry.name));
            }
        }
    }

    return worlds;
}
