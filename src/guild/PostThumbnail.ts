import type { ArchiveEntryData } from "../archive/ArchiveEntry.js";

/** The image shown for an archive entry in embeds: its first image (processed if it was), else the post's thumbnail. */
export function getPostThumbnailURL(entryData: ArchiveEntryData): string | null {
    if (entryData.images.length === 0) {
        return null;
    }

    if (entryData.images[0].processedUrl) {
        return entryData.images[0].processedUrl;
    }

    if (entryData.post?.thumbnailURL) {
        return entryData.post.thumbnailURL;
    }

    return entryData.images[0].url;
}
