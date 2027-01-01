import fs from 'node:fs/promises';
import Path from 'path';

function isPathContainedIn(parentResolved: string, childResolved: string): boolean {
    if (childResolved === parentResolved) {
        return true;
    }

    const normalizedParent = parentResolved.endsWith(Path.sep) ? parentResolved : `${parentResolved}${Path.sep}`;
    return childResolved.startsWith(normalizedParent);
}

export function safeJoinPath(basePath: string, ...parts: string[]): string {
    let currentPath = Path.normalize(basePath);

    for (const part of parts) {
        currentPath = safeResolvePath(currentPath, part);
    }

    return currentPath;
}

export function safeResolvePath(basePath: string, targetPath: string): string {
    const resolvedBase = Path.resolve(basePath);
    const resolvedTarget = Path.resolve(basePath, targetPath);

    if (!isPathContainedIn(resolvedBase, resolvedTarget)) {
        throw new Error(`Path traversal detected while resolving "${targetPath}" from "${basePath}"`);
    }

    return resolvedTarget;
}

export function safeJoinPathOrNull(basePath: string, ...parts: string[]): string | null {
    try {
        return safeJoinPath(basePath, ...parts);
    } catch {
        return null;
    }
}

export function safeWorkspacePath(pathValue: string): string {
    return safeResolvePath(process.cwd(), pathValue);
}

export function safeWorkspacePathOrNull(pathValue: string): string | null {
    try {
        return safeWorkspacePath(pathValue);
    } catch {
        return null;
    }
}


/** A public name or cache key is one component, never a path or a repository control file. */
export function fileLeaf(name: string): string {
    if (!name || name.startsWith('.') || name.endsWith('.') || name.trim() !== name || Buffer.byteLength(name) > 255
        || /[/\\:\p{Cc}]/u.test(name) || /^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(name)) {
        throw new Error('Invalid managed filename');
    }
    return name;
}

/** Only these historical directory prefixes are used by published downloads. */
export function mediaPath(root: string, key: string, archived = false): string {
    const parts = key.split('/');
    const leaf = fileLeaf(parts.pop()!);
    if (parts.length && (!archived || parts.length !== 1 || !['attachments', 'comments_attachments', 'images'].includes(parts[0]))) {
        throw new Error('Invalid attachment path');
    }
    return safeJoinPath(safeWorkspacePath(root), ...parts, leaf);
}

/** Check each existing parent *before* creating the next. The bot owns the workspace,
 * including its private scratch directories. An archive checkout can contain symlinks. */
export async function managedDirectory(dir: string, create = true): Promise<string> {
    const target = safeWorkspacePath(dir);
    let current = process.cwd();
    for (const name of Path.relative(current, target).split(Path.sep)) {
        if (!name) continue;
        if (/^\.git$/i.test(name)) throw new Error('Refusing a repository control directory');
        current = Path.join(current, name);
        let stats = await statIfPresent(current);
        if (!stats && create) {
            await fs.mkdir(current).catch(error => {
                if (error.code !== 'EEXIST') throw error;
            });
            stats = await fs.lstat(current);
        }
        if (!stats?.isDirectory()) throw new Error('Missing or unsafe managed directory');
    }
    return target;
}

async function statIfPresent(file: string) {
    return fs.lstat(file).catch(error => {
        if (error.code === 'ENOENT') return null;
        throw error;
    });
}

/** Never follow, truncate, rename or reuse a link in place of a regular file. */
export async function managedFile(file: string, createParents = false) {
    const target = safeWorkspacePath(file);
    await managedDirectory(Path.dirname(target), createParents);
    const stats = await statIfPresent(target);
    if (stats && (!stats.isFile() || stats.nlink !== 1)) throw new Error('Unsafe managed file');
    return stats;
}

// A long download or optimization may outlast the cleanup interval.
const active = new Set<string>();
export function temporaryInUse(path: string) { return active.has(path); }
export function holdTemporary(path: string) {
    active.add(path);
    return () => active.delete(path);
}

export async function privateDirectory(root: string, prefix: string) {
    const folder = await fs.mkdtemp(safeJoinPath(await managedDirectory(root), fileLeaf(prefix)));
    holdTemporary(folder);
    return folder;
}

export async function removePrivateDirectory(folder: string) {
    if (!active.has(folder)) throw new Error("Unknown temporary directory");
    try { await fs.rm(folder, { recursive: true, force: true }); }
    finally { active.delete(folder); }
}
