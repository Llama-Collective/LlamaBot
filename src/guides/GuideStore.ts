import fs from "fs/promises";
import type { GuildHolder } from "../GuildHolder.js";
import { isFeatureOn } from "../features/Features.js";
import { writeFileAtomic } from "../utils/AtomicFile.js";
import { safeJoinPath } from "../utils/SafePath.js";
import { renderGuide } from "./GuideCheck.js";
import { DEFAULT_CHARTER, type GuideFiles } from "./GuideTypes.js";

/**
 * The guides' files in the archive repository (plan §5.5.7): `guides/items.json`, `guides/observations.json`,
 * `guides/charter.md`, and one rendered `guides/<channel code>.md` per category with accepted items. Every change is
 * one commit, made under the repository lock. An archive that never turns testingGuides on gets no `guides/` folder.
 */

function folder(holder: GuildHolder): string {
    return safeJoinPath(holder.getGuildFolder(), "archive", "guides");
}

async function readJson<T>(path: string, fallback: T): Promise<T> {
    try {
        return JSON.parse(await fs.readFile(path, "utf-8")) as T;
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return fallback;
        throw error;
    }
}

/** The archive's guides as stored (empty, with the default charter, before the first change). */
export async function readGuides(holder: GuildHolder): Promise<GuideFiles> {
    const base = folder(holder);
    const items = await readJson<GuideFiles["items"]>(safeJoinPath(base, "items.json"), []);
    const observations = await readJson<GuideFiles["observations"]>(safeJoinPath(base, "observations.json"), []);
    let charter = DEFAULT_CHARTER;
    try {
        charter = await fs.readFile(safeJoinPath(base, "charter.md"), "utf-8");
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    return { items, observations, charter: charter.trim() };
}

/**
 * Reads the guides, lets `change` modify them, writes and commits the result with `message`, all under the repository
 * lock so two decisions never overwrite each other. `change` returns false to write nothing.
 */
export async function changeGuides(holder: GuildHolder, message: string, change: (files: GuideFiles) => boolean | Promise<boolean>): Promise<GuideFiles> {
    const repository = holder.getRepositoryManager();
    return repository.withRepoLock(async () => {
        const files = await readGuides(holder);
        if (!isFeatureOn(holder, "testingGuides") || !(await change(files))) return files;
        const base = folder(holder);
        await fs.mkdir(base, { recursive: true });
        const paths: string[] = [];
        const write = async (name: string, text: string) => {
            const path = safeJoinPath(base, name);
            await writeFileAtomic(path, text);
            paths.push(path);
        };
        await write("items.json", JSON.stringify(files.items, null, 2));
        await write("observations.json", JSON.stringify(files.observations, null, 2));
        await write("charter.md", files.charter.trim() + "\n");
        const channels = await repository.getChannelReferences();
        const categories = new Set(files.items.map(item => item.scope.category));
        for (const code of categories) {
            const channel = channels.find(candidate => candidate.code === code);
            if (!/^[A-Za-z0-9_-]{1,32}$/.test(code)) continue;
            const filename = code.toLowerCase() === "charter" ? `category-${code}.md` : `${code}.md`;
            await write(filename, renderGuide(channel?.name ?? code, files.items.filter(item => item.scope.category === code)));
        }
        await repository.commitAndPush(`Guides: ${message}`, paths);
        return files;
    });
}
