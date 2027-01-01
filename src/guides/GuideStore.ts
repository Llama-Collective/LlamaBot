import fs from "fs/promises";
import type { GuildHolder } from "../GuildHolder.js";
import { isFeatureOn } from "../features/Features.js";
import { replaceManagedFile, writeFileAtomic } from "../utils/AtomicFile.js";
import { safeJoinPath } from "../utils/SafePath.js";
import { renderGuide } from "./GuideCheck.js";
import { DEFAULT_CHARTER, scopeKey, WHOLE_SERVER, type GuideFiles } from "./GuideTypes.js";

/** Review history stays beside the archive checkout, outside Git. The order arrays let the
 * agent see the original sequence of evidence and decisions after the split. During a publish,
 * the same atomic file also holds the intended public snapshot until Git has committed it. */
type GuideReview = Pick<GuideFiles, "items" | "observations"> & {
    itemOrder: string[];
    observationOrder: string[];
    publish?: { files: GuideFiles; scopes: string[] };
};

function reviewPath(holder: GuildHolder) {
    return safeJoinPath(holder.getGuildFolder(), "guide-review.json");
}

function folder(holder: GuildHolder): string {
    return safeJoinPath(holder.getGuildFolder(), "archive", "guides");
}

// Only upgrade the exact original stock charter. A maintainer's own rules take precedence.
const oldDefault = DEFAULT_CHARTER.replace("help people test submissions across this server or in a specific category", "help someone test a submission of this category");

async function readJson<T>(path: string, fallback: T): Promise<T> {
    try {
        return JSON.parse(await fs.readFile(path, "utf-8")) as T;
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return fallback;
        throw error;
    }
}

/** Older checkouts also contain suggestions, rejections and uncited observations. */
async function archiveGuides(holder: GuildHolder): Promise<GuideFiles> {
    const base = folder(holder);
    const items = await readJson<GuideFiles["items"]>(safeJoinPath(base, "items.json"), []);
    const observations = await readJson<GuideFiles["observations"]>(safeJoinPath(base, "observations.json"), []);
    let charter = DEFAULT_CHARTER;
    try {
        charter = await fs.readFile(safeJoinPath(base, "charter.md"), "utf-8");
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    return { items, observations, charter: charter.trim() === oldDefault ? DEFAULT_CHARTER : charter.trim() };
}

function approved(files: GuideFiles): GuideFiles {
    const items = files.items.filter(item => item.status === "accepted");
    const cited = new Set(items.flatMap(item => item.evidence));
    return { items, observations: files.observations.filter(row => cited.has(row.id)), charter: files.charter };
}

function mergeRows<T extends { id: string }>(published: T[], internal: T[], order: string[]) {
    const position = new Map(order.map((id, i) => [id, i]));
    const rows = new Map([...published, ...internal].map(row => [row.id, row]));
    return [...rows.values()].sort((a, b) => (position.get(a.id) ?? order.length) - (position.get(b.id) ?? order.length));
}

function merge(published: GuideFiles, review: GuideReview | undefined): GuideFiles {
    if (review === undefined) return published;
    return {
        items: mergeRows(published.items, review.items, review.itemOrder),
        observations: mergeRows(published.observations, review.observations, review.observationOrder),
        charter: published.charter,
    };
}

/** Staff and the guide agent need the whole record, including rejected and expired suggestions. */
export async function readGuides(holder: GuildHolder): Promise<GuideFiles> {
    const review = await readJson<GuideReview | undefined>(reviewPath(holder), undefined);
    return merge(review?.publish?.files ?? await archiveGuides(holder), review);
}

async function saveReview(holder: GuildHolder, review: GuideReview) {
    await replaceManagedFile(reviewPath(holder), async handle => {
        await handle.chmod(0o600);
        await handle.writeFile(JSON.stringify(review));
    });
}

/** Called under the repository lock. Apply the allow-list here too, including on recovery. */
async function publish(holder: GuildHolder, review: GuideReview, message: string) {
    if (!review.publish) return;
    const files = approved(review.publish.files);
    const repository = holder.getRepositoryManager();
    const base = folder(holder);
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
    // Refresh both ends of a move, including a scope that lost its last approved check.
    const scopes = new Set(review.publish.scopes);
    if (scopes.has(WHOLE_SERVER)) {
        await write("server-wide.md", renderGuide("Whole server", files.items.filter(item => item.scope.guild)));
    }
    for (const code of scopes) {
        if (!/^[A-Za-z0-9_-]{1,32}$/.test(code)) continue;
        const channel = channels.find(candidate => candidate.code === code);
        const filename = /^(charter|server-wide)$/i.test(code) ? `category-${code}.md` : `${code}.md`;
        await write(filename, renderGuide(channel?.name ?? code, files.items.filter(item => item.scope.category === code), scopes.has(WHOLE_SERVER)));
    }
    await repository.commitAndPush(`Guides: ${message}`, paths);
    delete review.publish;
    await saveReview(holder, review);
}

/** Save private decisions first so a crash cannot lose them when cleaning up a legacy checkout.
 * A private-only change never writes to the checkout or creates a commit. */
async function update(holder: GuildHolder, message: string, change?: (files: GuideFiles) => boolean | Promise<boolean>) {
    return holder.getRepositoryManager().withRepoLock(async () => {
        if (!isFeatureOn(holder, "testingGuides")) return readGuides(holder);
        const review = await readJson<GuideReview | undefined>(reviewPath(holder), undefined);
        if (review?.publish) await publish(holder, review, "finish publishing approved checks");
        const current = await archiveGuides(holder);
        const files = merge(structuredClone(current), review);
        const changed = change && await change(files);
        if (change && !changed) return files;
        const next = approved(files);
        const needsPublish = JSON.stringify(current) !== JSON.stringify(next);
        if (!changed && !needsPublish) return files;
        const cited = new Set(next.observations.map(row => row.id));
        const state: GuideReview = {
            items: files.items.filter(item => item.status !== "accepted"),
            observations: files.observations.filter(row => !cited.has(row.id)),
            itemOrder: files.items.map(item => item.id),
            observationOrder: files.observations.map(row => row.id),
        };
        if (needsPublish) {
            const scopes = [...approved(current).items, ...next.items].map(item => scopeKey(item.scope));
            state.publish = { files: next, scopes: [...new Set(scopes)] };
        }
        await saveReview(holder, state);
        if (needsPublish) await publish(holder, state, JSON.stringify(current) === JSON.stringify(approved(current))
            ? message : "publish only accepted testing checks");
        return files;
    });
}

/** At startup and daily, migrate old archives and retry interrupted publications. */
export async function syncPublishedGuides(holder: GuildHolder) {
    if (isFeatureOn(holder, "testingGuides")) await update(holder, "publish only accepted testing checks");
}

/** Serialize decisions and releases under the same lock. A false result leaves the record alone. */
export async function changeGuides(holder: GuildHolder, message: string, change: (files: GuideFiles) => boolean | Promise<boolean>): Promise<GuideFiles> {
    return update(holder, message, change);
}
