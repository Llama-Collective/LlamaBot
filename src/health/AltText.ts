import { createHash } from "node:crypto";
import type { Image } from "../submissions/Image.js";
import type { Submission } from "../submissions/Submission.js";
import { SubmissionConfigs } from "../submissions/SubmissionConfigs.js";

export const ALT_LIMIT = 300;

export function cleanAlt(text: string): string {
    return text.replace(/\s+/g, " ").trim().slice(0, ALT_LIMIT);
}

/** Guards a modal against an image replacement, reorder or concurrent author edit. */
export function imageVersion(images: readonly Image[]): string {
    const snapshot = images.map(({ id, hash, name, alt }) => [id, hash, name, alt]);
    // Invalidate forms opened before automatic drafts were removed.
    return createHash("sha256").update(JSON.stringify(["manual", snapshot])).digest("base64url");
}

export function imageFields(submission: Submission) {
    const config = submission.getConfigManager();
    const images = config.getConfig(SubmissionConfigs.IMAGES) ?? [];
    return images.slice(0, 5).map(image => ({ image, text: image.alt ?? "" }));
}

/** Apply all of the author's edits together. A blank field intentionally clears the description. */
export function confirmAltText(submission: Submission, version: string, values: readonly string[]): boolean {
    const config = submission.getConfigManager();
    const images = config.getConfig(SubmissionConfigs.IMAGES) ?? [];
    if (submission.imagesProcessing || !images.length || imageVersion(images) !== version || values.length !== Math.min(images.length, 5)) return false;
    const next = images.map((image, i) => {
        if (i >= values.length) return image;
        const alt = cleanAlt(values[i]);
        const result = { ...image };
        if (alt) result.alt = alt;
        else delete result.alt;
        return result;
    });
    config.setConfig(SubmissionConfigs.IMAGES, next);
    config.deleteConfig(SubmissionConfigs.ALT_DRAFTS);
    return true;
}
