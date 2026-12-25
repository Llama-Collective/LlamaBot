import type { VersionRange } from "../health/VersionRange.js";
import type { EntryRelationKind } from "../submissions/SubmissionState.js";
import { Snowflake } from "discord.js";
import { Attachment } from "../submissions/Attachment.js";
import { Author } from "../submissions/Author.js";
import { Image } from "../submissions/Image.js";
import { Tag } from "../submissions/Tag.js";
import fs from "fs/promises";
import { StyleInfo, SubmissionRecords } from "../utils/MarkdownUtils.js";
import { Reference } from "../utils/ReferenceUtils.js";
import { safeJoinPath, safeWorkspacePath } from "../utils/SafePath.js";
import { writeFileAtomic } from "../utils/AtomicFile.js";
import { discordAttachmentLink } from "../utils/attachments/AttachmentKinds.js";

export type DiscordPostReference = {
    forumId: Snowflake;
    threadId: Snowflake;
    threadURL: string;
    thumbnailURL?: string;
    continuingMessageIds: Snowflake[];
    uploadMessageId: Snowflake;
}

export type ArchiveEntryData = {
    id: Snowflake;
    name: string;
    code: string;

    reservedCodes: string[];
    pastPostThreadIds: Snowflake[];

    authors: Author[];
    endorsers: Author[];
    tags: Tag[];

    images: Image[];
    attachments: Attachment[];

    records: SubmissionRecords;
    styles: Record<string, StyleInfo>;
    references: Reference[];
    author_references: Reference[];

    /// For routing
    post?: DiscordPostReference;

    timestamp?: number; // legacy
    archivedAt: number;
    updatedAt: number;

    // comments
    num_comments: number;

    // Archive health (plan §11.9; flag archiveHealth). Written only where it is on; the website ignores what it does
    // not read yet.
    /** The version range parsed from the post's version section, beside its text (decision 86). */
    versionRange?: VersionRange;
    /** Relations to other entries an editor confirmed (§11.9 B). */
    relations?: { kind: EntryRelationKind; code: string }[];
    /** Figures linked from the text (Discord CDN links, which expire), stored in the entry's folder (§11.9 D). */
    figures?: { url: string; path: string }[];
}

/** The oldest entries used one timestamp for publication and edits. */
export function entryTimes(entry: ArchiveEntryData) {
    const archivedAt = entry.archivedAt ?? entry.timestamp ?? entry.updatedAt;
    return { archivedAt, updatedAt: entry.updatedAt ?? archivedAt };
}

/** Preserve the old address on moves, including posts made before history arrays existed. */
export function entryHistory(entry?: ArchiveEntryData | null) {
    const codes = new Set(entry?.reservedCodes);
    const threads = new Set(entry?.pastPostThreadIds);
    if (entry?.code) codes.add(entry.code);
    if (entry?.post?.threadId) threads.add(entry.post.threadId);
    return { codes: [...codes], threads: [...threads] };
}

/** Both public clients prefer downloadUrl over the repository path. A signed Discord
 * download expires. Keep the source URL for attribution and preserve explicit mirrors. */
function publishedFile<T extends Attachment | Image>(file: T): T {
    if (!file.path || !file.canDownload || !discordAttachmentLink(file.downloadUrl)) return file;
    const local = { ...file };
    delete local.downloadUrl;
    return local;
}

export class ArchiveEntry {
    private data: ArchiveEntryData;
    private folderPath: string;
    private fromDisk = false;

    constructor(data: ArchiveEntryData, folderPath: string) {
        this.data = data;
        this.folderPath = safeWorkspacePath(folderPath);
    }

    public getData(): ArchiveEntryData {
        return this.data;
    }

    public getFolderPath(): string {
        return this.folderPath;
    }

    public getDataPath(): string {
        return safeJoinPath(this.folderPath, 'data.json');
    }

    public async savePrivate(): Promise<void> {
        const dataPath = this.getDataPath();

        // A metadata-only edit of an existing entry must keep older keys and third-party fields in file order.
        // Fresh publications still use the explicit list of public fields.
        const dataCleaned: ArchiveEntryData = this.fromDisk ? this.data : {
            id: this.data.id,
            name: this.data.name,
            code: this.data.code,
            reservedCodes: this.data.reservedCodes,
            pastPostThreadIds: this.data.pastPostThreadIds,
            authors: this.data.authors,
            endorsers: this.data.endorsers,
            tags: this.data.tags,
            // Discord display URLs are transient. Only local image paths belong to the archive.
            images: this.data.images.map(({ processedUrl: _preview, ...image }) => publishedFile(image)),
            attachments: this.data.attachments.map(publishedFile),
            records: this.data.records,
            styles: this.data.styles,
            references: this.data.references,
            author_references: this.data.author_references,
            post: this.data.post ? { ...this.data.post, thumbnailURL: undefined } : undefined,
            archivedAt: this.data.archivedAt,
            updatedAt: this.data.updatedAt,
            num_comments: this.data.num_comments,
            versionRange: this.data.versionRange,
            relations: this.data.relations,
            figures: this.data.figures,
        };

        // Metadata-only edits retain legacy fields. Never put a Discord-only Crea
        // preview into GitHub, even if an older instance saved one with the entry.
        const json = JSON.stringify(dataCleaned, (key, value) => {
            if ((key === "processedUrl" || key === "thumbnailURL" || key === "downloadUrl") &&
                typeof value === "string" && /^https?:\/\/[^/]+\/archives\/preview\.png\?p=/.test(value)) return undefined;
            return value;
        }, 2);
        return writeFileAtomic(dataPath, json);
    }

    public static async fromFolder(folder: string): Promise<ArchiveEntry | null> {
        const safeFolder = safeWorkspacePath(folder);
        const dataPath = safeJoinPath(safeFolder, 'data.json');
        try {
            const data: ArchiveEntryData = JSON.parse(await fs.readFile(dataPath, 'utf-8'));
            const entry = new ArchiveEntry(data, safeFolder);
            entry.fromDisk = true;
            return entry;
        } catch (error) {
            return null;
        }
    }

}
