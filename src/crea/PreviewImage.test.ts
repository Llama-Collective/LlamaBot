import "../testing/nativeStubs.js";
import { test } from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, verify } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { ArchiveEntry, type ArchiveEntryData } from "../archive/ArchiveEntry.js";
const { makeEntryReadMe } = await import("../archive/ReadMeMaker.js");
import type { GuildHolder } from "../GuildHolder.js";
import { embedImageUrl, PreviewChecks, selectedImage, signedPreview } from "./PreviewImage.js";

const { privateKey, publicKey } = generateKeyPairSync("ed25519");
const ids = ["1500000000000000100", "1500000000000000101", "1500000000000000102"] as const;

test("the signed image URL is stable per upload and carries no material for a testing session", async () => {
    const url = signedPreview(...ids, privateKey)!;
    assert.equal(new URL(url).origin, new URL(process.env.CREA_PUBLIC_API_URL || "https://capi.llamamc.org").origin);
    assert.equal(new URL(url).protocol, "https:");
    const [guild, submission, image, signature] = new URL(url).searchParams.get("p")!.split(".");
    assert.deepEqual([guild, submission, image], ids);
    assert.ok(verify(null, Buffer.from("preview." + ids.join(".")), publicKey, Buffer.from(signature, "base64url")));
    assert.equal(signedPreview(...ids, privateKey), url);
    assert.notEqual(signedPreview(guild, submission, submission, privateKey), url);
    assert.equal(signedPreview(guild, submission, "../image", privateKey), undefined);
    assert.equal(
        embedImageUrl("https://cdn.discordapp.com/attachments/1/2/image.png?ex=42&hm=abc"),
        "https://cdn.discordapp.com/attachments/1/2/image.png"
    );
    assert.equal(embedImageUrl("javascript:bad"), undefined);
});

test("only confirmed, ready Crea images make it to Discord, including after a slow save", async () => {
    const url = signedPreview(...ids, privateKey)!;
    let calls = 0;
    const checks = new PreviewChecks(async (input, options) => {
        assert.equal(input, url);
        assert.equal(options?.method, "HEAD");
        assert.equal(options?.redirect, "error");
        calls++;
        if (calls === 1) return new Response(null, { status: 404 });
        if (calls === 2) return new Response(null, { headers: { "content-type": "text/html" } });
        return new Response(null, { headers: { "content-type": "image/png", "content-length": "424" } });
    });
    assert.equal(await checks.image(url), undefined);
    assert.equal(await checks.image(url), undefined);
    assert.deepEqual(await Promise.all([checks.image(url), checks.image(url)]), [url, url]);
    assert.equal(await checks.image(url), url);
    assert.equal(calls, 3);
    assert.equal(
        await new PreviewChecks(async () => {
            throw new Error("offline");
        }).image(url),
        undefined
    );
});

test("preview URLs live only on Discord, never in a fresh archive entry or README", async (t) => {
    const holder = { getGuildId: () => ids[0], getBot: () => ({ getCreaGrantKey: () => privateKey }) } as unknown as GuildHolder;
    const image = { id: ids[2], name: "indicator.png", path: "images/indicator.png", url: "https://example.org/original.png" };
    const entry = {
        id: ids[1],
        name: "Indicator",
        code: "RC1",
        images: [image],
        authors: [],
        endorsers: [],
        tags: [],
        attachments: [],
        records: {},
        styles: {},
        references: [],
        author_references: [],
        reservedCodes: [],
        pastPostThreadIds: [],
        archivedAt: 1,
        updatedAt: 1,
        num_comments: 0,
        post: { threadURL: "https://discord.com/channels/1/2" },
    } as unknown as ArchiveEntryData;
    const link = selectedImage(holder, entry.id, entry.images[0]);
    assert.ok(link && !JSON.stringify(entry).includes(link));
    assert.equal(selectedImage(holder, entry.id, { ...entry.images[0], name: "SPOILER_indicator.png" }), undefined);
    entry.images[0].processedUrl = link;
    entry.post!.thumbnailURL = link;
    const dir = await fs.mkdtemp(path.join(process.cwd(), "test-preview-"));
    t.after(() => fs.rm(dir, { recursive: true, force: true }));
    const saved = new ArchiveEntry(entry, dir);
    await saved.savePrivate();
    const serialized = await fs.readFile(saved.getDataPath(), "utf8");
    assert.doesNotMatch(serialized, /thumbnailURL|processedUrl|preview\.png\?p=/);
    assert.match(serialized, /images\/indicator.png/);
    const readme = makeEntryReadMe(entry, [], {});
    assert.match(readme, /images\/indicator.png/);
    assert.ok(!readme.includes(link));
    assert.equal(entry.images[0].processedUrl, link);
});
