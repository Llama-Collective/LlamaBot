import { createHash } from 'crypto'
import { replaceManagedFile } from '../AtomicFile.js'
import got, { type OptionsInit } from 'got'
import { Transform } from 'stream'
import { pipeline } from 'stream/promises'
import type { Bot } from '../../Bot.js'
import { formatSize } from '../StringUtils.js'
import { DISCORD_ATTACHMENT_REGEX } from './AttachmentKinds.js'

/** Downloading attachment files, with a size limit, and refreshing expired Discord CDN links first. */

/**
 * The most bytes downloaded for one attachment or image. Every downloadable attachment is a Discord file, and
 * Discord's largest upload limit (Nitro) is 500 MB, so this is twice the largest legitimate file.
 */
export const MAX_ATTACHMENT_DOWNLOAD_BYTES = 1024 * 1024 * 1024; // 1 GB

export class DownloadTooLargeError extends Error {
    constructor(readonly maxBytes: number) {
        super(`Download exceeds the ${formatSize(maxBytes)} limit`);
    }
}

/**
 * Streams a URL into a file, aborting once more than maxBytes arrive (or the response says it is larger). The file
 * is written beside its target and renamed into place only when complete, so a failed download leaves no file.
 * @returns The SHA-256 hex digest of the downloaded bytes.
 */
export async function downloadToFile(
    url: string, filePath: string, maxBytes: number = MAX_ATTACHMENT_DOWNLOAD_BYTES,
    options: Pick<OptionsInit, "followRedirect" | "retry" | "timeout" | "signal"> = {},
): Promise<string> {
    if (!Number.isSafeInteger(maxBytes) || maxBytes < 0) throw new Error('Invalid download limit');
    maxBytes = Math.min(maxBytes, MAX_ATTACHMENT_DOWNLOAD_BYTES);
    const hash = createHash('sha256');
    let received = 0;
    let tooLarge = false;
    const counter = new Transform({
        transform(chunk: Buffer, _encoding, callback) {
            received += chunk.length;
            if (received > maxBytes) {
                tooLarge = true;
                callback(new DownloadTooLargeError(maxBytes));
                return;
            }
            hash.update(chunk);
            callback(null, chunk);
        }
    });

    try {
        await replaceManagedFile(filePath, async handle => {
            const download = got.stream(url, { timeout: { request: 120_000 }, retry: { limit: 0 }, ...options });
            download.once('response', response => {
                const declared = Number(response.headers['content-length']);
                if (Number.isFinite(declared) && declared > maxBytes) {
                    tooLarge = true;
                    download.destroy(new DownloadTooLargeError(maxBytes));
                }
            });
            await pipeline(download, counter, source => handle.writeFile(source));
        });
    } catch (error) {
        // got wraps an error passed to destroy() in its own RequestError; report the limit either way.
        throw tooLarge ? new DownloadTooLargeError(maxBytes) : error;
    }
    return hash.digest('hex');
}

/** The answer of Discord's /attachments/refresh-urls; checked before use. */
type RefreshUrlsResponse = { refreshed_urls?: unknown } | null | undefined;

export async function refreshAttachments(
    attachmentURLs: string[],
    bot: Bot
): Promise<string[]> {
    if (!attachmentURLs || attachmentURLs.length === 0) {
        return [];
    }

    const attachmentObjects: { url: string }[] = attachmentURLs.map(url => ({ url }));
    const expiringAttachments = attachmentObjects.filter(obj => {
        const url = obj.url;
        if (!url) return false; // No URL provided

        // Check if discord cdn (supports both cdn.discordapp.com and media.discordapp.net)
        if (!DISCORD_ATTACHMENT_REGEX.test(url)) {
            return false; // Not a Discord CDN URL
        }
        // get the `ex` parameter from the URL
        const urlObj = new URL(url);
        const exParam = urlObj.searchParams.get('ex');
        if (!exParam) return true; // No expiration parameter
        if (parseInt(exParam, 16) * 1000 > Date.now()) { // If the expiration is in the future, keep it
            return !(urlObj.searchParams.get("is") && urlObj.searchParams.get("hm"))
        }
        // check other parameters
        return true;
    });

    if (expiringAttachments.length > 0) {
        try {
            const result = await bot.client.rest.post('/attachments/refresh-urls', {
                body: {
                    attachment_urls: expiringAttachments.map(a => a.url)
                },
            }) as RefreshUrlsResponse;
            if (!result || !result.refreshed_urls || !Array.isArray(result.refreshed_urls)) {
                throw new Error('Invalid response from attachment refresh API');
            }

            result.refreshed_urls.forEach((data: { original: string, refreshed: string }) => {
                if (!data.original || !data.refreshed) {
                    console.warn(`Invalid data received for attachment refresh: ${JSON.stringify(data)}`);
                    return;
                }
                const index = attachmentObjects.findIndex(obj => obj.url === data.original);
                if (index !== -1) {
                    attachmentObjects[index].url = data.refreshed;
                } else {
                    console.warn(`Original URL ${data.original} not found in attachment objects.`);
                }
            });
        } catch (error: any) {
            console.error(`Failed to refresh attachment URLs: ${error.message}`);
            throw new Error(`Failed to refresh attachment URLs, try reuploading the files directly to the thread. Error: ${error.message}`);
        }
    }
    return attachmentObjects.map(obj => obj.url);
}

/** Refresh only downloads that need the network. Finish every write before
 * returning a failure so a retry never competes with the previous batch. */
export async function downloadBatch<T extends { url: string }>(
    files: readonly T[], bot: Bot, download: (file: T, url: string) => Promise<void>,
): Promise<void> {
    const urls = await refreshAttachments(files.map(file => file.url), bot);
    const results = await Promise.allSettled(files.map((file, i) => download(file, urls[i])));
    const failed = results.find(result => result.status === "rejected");
    if (failed) throw failed.reason;
}
