import "../testing/nativeStubs.js";
import assert from "node:assert/strict";
import { test } from "node:test";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { uploadGroups, importParts } from "./UploadGroups.js";
import { singleMessage } from "./Outbound.js";
import type { ArchiveEntryData } from "../archive/ArchiveEntry.js";
import { GuildConfigs } from "../config/GuildConfigs.js";
import { fakeGuild } from "../testing/FakeGuild.js";
import { DiscordLimitError } from "./DiscordLimits.js";

const mib = 1024 ** 2;
const upload = (id: number, size: number) => ({
    id: String(id),
    size,
    url: `https://cdn.discordapp.com/attachments/1/${id}/archive-${id}.zip?ex=01`,
});

test("an old channel import splits file count, total size and text while keeping every file reachable", async () => {
    const files = [
        ...Array.from({ length: 21 }, (_, i) => upload(i, 50)),
        upload(21, 19 * mib),
        upload(22, 8 * mib),
        upload(23, 20 * mib),
        upload(24, 21 * mib),
        { ...upload(25, 30 * mib), spoiler: true },
    ];
    const { groups, oversized } = uploadGroups(files);
    assert.deepEqual(
        groups.map((g) => g.length),
        [10, 10, 2, 1, 1]
    );
    assert.deepEqual(oversized, files.slice(-2));
    const content = "🌱".repeat(5000);
    const parts = importParts(content, files);
    const full = parts.map((m) => m.content).join("");
    assert.ok(full.startsWith(content));
    assert.ok(full.includes(files[24].url));
    assert.ok(full.endsWith("|| " + files[25].url + " ||"));
    assert.deepEqual(
        parts.flatMap((p) => p.files),
        files.slice(0, 24)
    );
    for (const part of parts) {
        const attachments = part.files.map((file) => ({ attachment: file.url, name: "a.zip", size: file.size }));
        await singleMessage({ ...part, files: attachments }, true);
    }
    assert.throws(() => importParts("x", [{ size: 30 * mib, url: "invalid" }]), DiscordLimitError);
    assert.deepEqual(importParts("", []), [{ content: "(no content)", files: [] }]);
    assert.equal(importParts("", files.slice(0, 1))[0].content, "");
});

test("a single archive upload respects its total bytes and all files still have links", async (t) => {
    const { PostEmbed } = await import("../embed/PostEmbed.js");
    const folder = await fs.mkdtemp(path.join(os.tmpdir(), "llama-post-"));
    t.after(() => fs.rm(folder, { recursive: true, force: true }));
    const holder = fakeGuild();
    holder.getConfigManager().setConfig(GuildConfigs.GITHUB_REPO_URL, "https://github.com/example/archive");
    Object.assign(holder, { getRepositoryManager: () => ({ getConfigManager: () => ({ getConfig: () => [] }) }) });
    const attachments = Array.from({ length: 5 }, (_, i) => ({
        ...upload(i, 8 * mib),
        path: `entry-${i}.zip`,
        canDownload: true,
        name: `entry-${i}.zip`,
        contentType: "application/zip",
        timestamp: 12345,
    }));
    for (const item of attachments) {
        const file = path.join(folder, item.path);
        await fs.writeFile(file, "");
        await fs.truncate(file, item.size);
    }
    const data = { attachments, name: "Example" } as unknown as ArchiveEntryData;
    const message = await PostEmbed.createAttachmentUpload(folder, data);
    assert.equal(message.files.length, 3);
    await singleMessage(message, true);
    const text = await PostEmbed.createAttachmentMessage(holder, data, "main", "Archive/Test", null);
    for (const item of attachments) assert.ok(text.includes("/Archive/Test/" + item.name));
});
