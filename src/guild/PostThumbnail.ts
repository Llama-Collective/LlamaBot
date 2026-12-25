import type { ArchiveEntryData } from "../archive/ArchiveEntry.js";
import type { GuildHolder } from "../GuildHolder.js";
import { embedImageUrl, previewChecks, selectedImage } from "../crea/PreviewImage.js";

/** Published posts use the same selected PNG as the review board. No dependency on GitHub push timing.
 * Archives without a configured Crea key keep their existing Discord or external thumbnail source. */
export async function getPostThumbnailURL(holder: GuildHolder, entry: ArchiveEntryData): Promise<string | undefined> {
    const image = entry.images[0];
    if (!image || /^spoiler_/i.test(image.name) || /\/spoiler_/i.test(image.url)) return;
    const stable = selectedImage(holder, entry.id, image);
    if (stable) return previewChecks.image(stable);
    return embedImageUrl(image.processedUrl) ?? embedImageUrl(entry.post?.thumbnailURL) ?? embedImageUrl(image.url);
}
