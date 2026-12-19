import { lookup } from "node:dns";
import http from "node:http";
import https from "node:https";
import { isIP, type LookupFunction } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import ipaddr from "ipaddr.js";
import { DISCORD_ATTACHMENT_REGEX } from "../utils/attachments/AttachmentKinds.js";

export type LinkStatus = "ok" | "missing" | "unknown";
export type LinkCheck = { at: number; misses: number };
export type LinkChecks = Record<string, LinkCheck>;
const DAY = 86_400_000;
const PER_RUN = 12;

function externalUrl(text: string): URL | null {
    const url = URL.parse(text);
    if (!url || !["http:", "https:"].includes(url.protocol) || url.username || url.password || url.port) return null;
    if (!url.hostname.includes(".") || isIP(url.hostname) || url.hostname.startsWith("[") || DISCORD_ATTACHMENT_REGEX.test(url.href)) return null;
    if (/(?:^|\.)(?:localhost|local|internal|test|invalid|discord\.com|discordapp\.com|discordapp\.net)\.?$/i.test(url.hostname)) return null;
    url.hash = "";
    return url;
}

export function externalLinks(text: string): string[] {
    const urls = new Set<string>();
    for (const [value] of text.matchAll(/https?:\/\/[^\s<>"'\x60\])]+/gi)) {
        if (value.length > 2048) continue;
        const url = externalUrl(value.replace(/[.,;:!?]+$/, ""));
        if (url) urls.add(url.href);
    }
    return [...urls];
}

/** Check the actual destination used by the socket, including on redirects. Never send credentials or fetch a body. */
const publicLookup: LookupFunction = (hostname, options, callback) => {
    lookup(hostname, { all: true }, (error, addresses) => {
        if (error) return callback(error, "", 0);
        const publicAddresses = addresses.filter(({ address }) => ipaddr.parse(address).range() === "unicast");
        if (!publicAddresses.length) return callback(new Error("No public address"), "", 0);
        if (options.all) callback(null, publicAddresses);
        else callback(null, publicAddresses[0].address, publicAddresses[0].family);
    });
};

function head(url: URL, signal: AbortSignal): Promise<{ status: number; location?: string }> {
    return new Promise((resolve, reject) => {
        const client = url.protocol === "https:" ? https : http;
        const request = client.request(url, {
            method: "HEAD", agent: false, lookup: publicLookup, signal,
        }, response => {
            response.resume();
            resolve({ status: response.statusCode ?? 0, location: response.headers.location });
        });
        request.once("error", reject);
        request.end();
    });
}

export async function checkLink(text: string): Promise<LinkStatus> {
    let url = externalUrl(text);
    const signal = AbortSignal.timeout(5000);
    try {
        for (let i = 0; url && i < 4; i++) {
            const response = await head(url, signal);
            if (response.status === 404 || response.status === 410) return "missing";
            if (response.status >= 200 && response.status < 300) return "ok";
            if (response.status < 300 || response.status >= 400 || !response.location) return "unknown";
            url = externalUrl(new URL(response.location, url).href);
        }
    } catch (error) {
        if ((error as NodeJS.ErrnoException)?.code === "ENOTFOUND") return "missing";
    }
    return "unknown";
}

/** Keep the oldest checks moving, a few per day. Only two independent misses reach the staff board. */
export async function checkDueLinks(
    urls: ReadonlySet<string>, previous: LinkChecks, now: number, check = checkLink,
): Promise<LinkChecks> {
    const next: LinkChecks = {};
    const due: string[] = [];
    for (const url of urls) {
        const before = previous[url];
        if (before) next[url] = before;
        if (!before || now - before.at >= (before.misses === 1 ? DAY : 7 * DAY)) due.push(url);
    }
    due.sort((a, b) => (previous[a]?.at ?? 0) - (previous[b]?.at ?? 0));
    for (const [i, url] of due.slice(0, PER_RUN).entries()) {
        if (i) await delay(1000);
        const result = await check(url);
        let misses = previous[url]?.misses ?? 0;
        if (result === "missing") misses++;
        if (result === "ok") misses = 0;
        next[url] = { at: now, misses };
    }
    return next;
}
