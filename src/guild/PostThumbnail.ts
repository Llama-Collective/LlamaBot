import type { ArchiveEntry, ArchiveEntryData } from "../archive/ArchiveEntry.js";
import type { GuildHolder } from "../GuildHolder.js";
import { embedImageUrl, previewChecks, selectedImage } from "../crea/PreviewImage.js";
import { archiveThumbnail } from "../utils/attachments/Images.js";
import { mediaPath } from "../utils/SafePath.js";

function postCover(entry: ArchiveEntryData) {
    const image = entry.images?.[0];
    if (!image || /^spoiler_/i.test(image.name) || /\/spoiler_/i.test(image.url) || /\/spoiler_/i.test(image.path ?? "")) return;
    return image;
}

/** The repository lock still protects these bytes. The log is sent later, when
 * the archive folder and Crea preview may both be gone. Never read a draft or comment. */
export async function capturePostCover(entry: ArchiveEntry): Promise<Buffer | undefined> {
    try {
        const image = postCover(entry.getData());
        if (!image?.path?.startsWith("images/")) return;
        return await archiveThumbnail(mediaPath(entry.getFolderPath(), image.path, true));
    } catch {
        // A broken legacy cover cannot prevent a publication or retraction.
        return;
    }
}

/** Published posts use the same selected PNG as the review board. No dependency on GitHub push timing.
 * Archives without a configured Crea key keep their existing Discord or external thumbnail source. */
export async function getPostThumbnailURL(holder: GuildHolder, entry: ArchiveEntryData): Promise<string | undefined> {
    const image = postCover(entry);
    if (!image) return;
    const stable = selectedImage(holder, entry.id, image);
    if (stable) return previewChecks.image(stable);
    return embedImageUrl(image.processedUrl) ?? embedImageUrl(entry.post?.thumbnailURL) ?? embedImageUrl(image.url);
}
