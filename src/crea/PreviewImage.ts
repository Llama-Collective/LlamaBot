import { sign, type KeyObject } from "node:crypto";
import type { GuildHolder } from "../GuildHolder.js";
import type { Image } from "../submissions/Image.js";
import type { Submission } from "../submissions/Submission.js";
import { SubmissionConfigs } from "../submissions/SubmissionConfigs.js";
import { discordAttachmentLink } from "../utils/attachments/AttachmentKinds.js";
import { CREA_PUBLIC_API_URL } from "./CreaUrls.js";

const snowflake = /^\d{17,20}$/;
const endpoint = CREA_PUBLIC_API_URL + "/archives/preview.png?p=";

export function isPreview(url?: string) {
    return url?.startsWith(endpoint) && /^\d{17,20}\.\d{17,20}\.\d{17,20}\.[A-Za-z0-9_-]{86}$/.test(url.slice(endpoint.length));
}

/** A deterministic, single-image link. Crea rechecks the current selection at read time.
 * Unlike a testing grant, this never identifies a member or authorizes an account action. */
export function signedPreview(archive: string, submission: string, image: string, key: KeyObject): string | undefined {
    if (![archive, submission, image].every((id) => snowflake.test(id)) || key.asymmetricKeyType !== "ed25519") return;
    const ids = `${archive}.${submission}.${image}`;
    const signature = sign(null, Buffer.from("preview." + ids, "ascii"), key).toString("base64url");
    return endpoint + ids + "." + signature;
}

export function selectedImage(holder: GuildHolder, submission: string, image: Image | undefined): string | undefined {
    if (!image?.path || /^spoiler_/i.test(image.name) || /\/spoiler_/i.test(image.url)) return;
    const key = holder.getBot?.()?.getCreaGrantKey?.();
    return key ? signedPreview(holder.getGuildId(), submission, image.id, key) : undefined;
}

/** Legacy previews use only a real Discord attachment and omit its expiring query parameters. */
export function previewImage(url?: string): string | undefined {
    const safe = discordAttachmentLink(url);
    if (!safe) return;
    const parsed = new URL(safe);
    if (!/^\/attachments\/\d+\/\d+\/(?!SPOILER_)[^/]+$/i.test(parsed.pathname)) return;
    const clean = parsed.origin + parsed.pathname;
    return clean.length <= 2048 ? clean : undefined;
}

/** Drafts and the review board share the same first selected, non-spoiler image.
 * Only Discord sees this URL. Check readiness before handing a new preview to Discord. */
export function submissionPreview(submission: Submission): string | undefined {
    const images = submission.getConfigManager().getConfig(SubmissionConfigs.IMAGES) ?? [];
    for (const image of images) {
        if (/^spoiler_/i.test(image.name) || /\/spoiler_/i.test(image.url)) continue;
        const url =
            selectedImage(submission.getGuildHolder(), submission.getId(), image) ??
            previewImage(image.url) ??
            previewImage(image.processedUrl);
        if (url) return url;
    }
}

/** For temporary pickers (before selection) and older archives without Crea. Discord's image
 * fields take the CDN path without expiring parameters. Ordinary download links stay literal. */
export function embedImageUrl(value?: string | null): string | undefined {
    if (!value || /[\s<>]/.test(value)) return;
    const url = URL.parse(value);
    if (!url || !["https:", "http:"].includes(url.protocol) || url.username || url.password) return;
    const result = discordAttachmentLink(value) ? url.origin + url.pathname : url.href;
    return result.length <= 2048 ? result : undefined;
}

/** Discord caches failed fetches. Only give it a new Crea URL after the public service sees the
 * saved selection. A slow service should cost the thumbnail, never the whole review/announcement. */
export class PreviewChecks {
    private readonly active = new Map<string, Promise<boolean>>();
    private readonly ready = new Map<string, number>();
    constructor(private readonly request: typeof fetch = fetch) {}

    async image(url: string | undefined): Promise<string | undefined> {
        if (!url || !isPreview(url)) return embedImageUrl(url);
        if ((this.ready.get(url) ?? 0) > Date.now()) return url;
        let request = this.active.get(url);
        if (!request) {
            request = this.probe(url).finally(() => this.active.delete(url));
            this.active.set(url, request);
        }
        return (await request) ? url : undefined;
    }

    private async probe(url: string): Promise<boolean> {
        try {
            const result = await this.request(url, { method: "HEAD", redirect: "error", signal: AbortSignal.timeout(1500) });
            if (
                result.status !== 200 ||
                result.headers.get("content-type") !== "image/png" ||
                !(Number(result.headers.get("content-length")) > 0)
            )
                return false;
            if (this.ready.size >= 512) this.ready.delete(this.ready.keys().next().value!);
            this.ready.set(url, Date.now() + 15 * 60_000);
            return true;
        } catch {
            return false;
        }
    }
}
export const previewChecks = new PreviewChecks();
