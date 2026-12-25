import fs from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
import type { ArchiveEntryData } from "../archive/ArchiveEntry.js";
import { getCommentsFilePath, readCommentsFile } from "../archive/ArchiveComments.js";
import { isFeatureOn } from "../features/Features.js";
import type { Submission } from "../submissions/Submission.js";
import { downloadToFile, refreshAttachments } from "../utils/attachments/Download.js";
import { copyManagedFile } from "../utils/AtomicFile.js";
import { managedFile, privateDirectory, safeJoinPath } from "../utils/SafePath.js";
import { recordText } from "./VersionRange.js";

const CDN = /https:\/\/(?:cdn\.discordapp\.com|media\.discordapp\.net)\/attachments\/(\d{17,20})\/(\d{17,20})\/([A-Za-z0-9_%+~.-]+)(?:\?[^\s)>\]"'#]*)?/gi;
const IMAGE_NAME = /\.(png|jpe?g|gif|webp|avif)$/i;
const MAX_BYTES = 8 * 1024 * 1024;
const MAX_DOWNLOADS = 12;
const PUBLISH_WAIT_MS = 15_000;

export type CdnLink = { url: string; source: string; attachmentId: string; fileName: string };
type Figures = NonNullable<ArchiveEntryData["figures"]>;

/** A stable URL for the index, plus the actual (usually signed) download URL. */
export function cdnLinks(text: string): CdnLink[] {
    const found = new Map<string, CdnLink>();
    for (const [match, channelId, attachmentId, rawName] of text.matchAll(CDN)) {
        const fileName = rawName.replace(/[.]+$/, "");
        if (!fileName || !IMAGE_NAME.test(fileName)) continue;
        const url = `https://cdn.discordapp.com/attachments/${channelId}/${attachmentId}/${fileName}`;
        const source = match.replace(/[.,;:]+$/, "");
        if (!found.has(attachmentId) || source.includes("?")) found.set(attachmentId, { url, source, attachmentId, fileName });
    }
    return [...found.values()];
}

export function figurePath(link: CdnLink): string {
    const safe = link.fileName.replace(/[^A-Za-z0-9._-]/g, "_").slice(-80);
    return `figures/${link.attachmentId}-${safe}`;
}

/** Resolve only links we actually saved. The author's free text is kept in the entry. */
export function localFigures(text: string, figures: ArchiveEntryData["figures"], resolve: (file: string) => string = file => file): string {
    if (!figures?.length) return text;
    const saved = new Map(figures.map(figure => [figure.url, figure.path]));
    return text.replace(CDN, match => {
        const link = cdnLinks(match)[0];
        if (!link) return match;
        const relative = saved.get(link.url);
        if (relative !== figurePath(link)) return match;
        return resolve(relative) + match.slice(link.source.length);
    });
}

export function recordsText(records: Readonly<Record<string, unknown>>): string {
    return Object.values(records).map(recordText).join("\n");
}

export type PreparedFigures = { folder: string; files: Map<string, string> };

/** Fetch before taking the repository lock. An unavailable figure is reported on the health board. */
export async function prepareFigures(submission: Submission): Promise<PreparedFigures | null> {
    const holder = submission.getGuildHolder();
    if (!isFeatureOn(holder, "archiveHealth")) return null;
    const revisions = submission.getRevisionsManager();
    const current = revisions.getCurrentRevision();
    const revision = current ? await revisions.getRevisionById(current.id) : null;
    if (!revision) return null;
    const existing = await holder.getRepositoryManager().findEntryBySubmissionId(submission.getId());
    const previous = existing?.entry.getData().figures ?? [];
    const comments = existing ? await readCommentsFile(getCommentsFilePath(existing.entry.getFolderPath())) : null;
    const text = [recordsText(revision.records), ...(comments ?? []).map(comment => comment.content)].join("\n");
    const links: CdnLink[] = [];
    for (const link of cdnLinks(text)) {
        const relative = figurePath(link);
        if (existing && previous.some(figure => figure.url === link.url && figure.path === relative)) {
            const file = safeJoinPath(existing.entry.getFolderPath(), relative);
            if (await fs.stat(file).then(stat => stat.isFile(), () => false)) continue;
        }
        links.push(link);
        if (links.length === MAX_DOWNLOADS) break;
    }
    if (!links.length) return null;

    const originals = links.map(link => link.source);
    const sources = await refreshAttachments(originals, holder.getBot()).catch(() => originals);
    const temp = submission.getTempFolder();
    const folder = await privateDirectory(temp, "figures-");
    const files = new Map<string, string>();
    const signal = AbortSignal.timeout(PUBLISH_WAIT_MS);
    for (const [i, link] of links.entries()) {
        if (signal.aborted) break;
        const source = sources[i];
        const refreshed = source && cdnLinks(source)[0];
        if (!refreshed || refreshed.url !== link.url || refreshed.source !== source) continue;
        const file = safeJoinPath(folder, link.attachmentId);
        try {
            await downloadToFile(source, file, MAX_BYTES, { followRedirect: false, retry: { limit: 0 }, timeout: { request: 5000 }, signal });
            const image = await sharp(file, { limitInputPixels: 64_000_000 }).metadata();
            const ext = path.extname(link.fileName).toLowerCase().slice(1);
            const expected = ext === "jpg" ? "jpeg" : ext === "avif" ? "heif" : ext;
            if (image.format === expected) files.set(link.url, file);
        } catch {
            // The entry can still be published. Keep the original URL and flag the missing copy.
        }
    }
    return { folder, files };
}

/** Run under the repository lock, after any entry-folder move and before data.json and the README are saved. */
export async function saveFigures(
    entry: ArchiveEntryData, entryFolder: string, previous: Figures = [], prepared: PreparedFigures | null,
    comments: readonly { content: string }[],
): Promise<void> {
    const text = [recordsText(entry.records), ...comments.map(comment => comment.content)].join("\n");
    const figures: Figures = [];
    for (const link of cdnLinks(text)) {
        const relative = figurePath(link);
        const target = safeJoinPath(entryFolder, relative);
        const file = prepared?.files.get(link.url);
        if (file) {
            await copyManagedFile(file, target);
        } else {
            if (!previous.some(figure => figure.url === link.url && figure.path === relative)) continue;
            if (!await fs.stat(target).then(stat => stat.isFile(), () => false)) continue;
        }
        figures.push({ url: link.url, path: relative });
    }
    if (figures.length) entry.figures = figures;
    else delete entry.figures;
    for (const figure of previous) {
        const link = cdnLinks(figure.url)[0];
        if (!link || figure.path !== figurePath(link) || figures.some(kept => kept.path === figure.path)) continue;
        const old = safeJoinPath(entryFolder, figure.path);
        if (await managedFile(old)) await fs.rm(old, { force: true });
    }
}
