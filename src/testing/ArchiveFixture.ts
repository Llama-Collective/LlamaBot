/** Local public archive for the compatibility tests. No Discord, embedding service or git remote. */
import "./nativeStubs.js";
import fs from "node:fs/promises";
import path from "node:path";
import type { Attachment } from "../submissions/Attachment.js";
import type { Author } from "../submissions/Author.js";
import type { ArchiveEntryData } from "../archive/ArchiveEntry.js";
import type { ArchiveRepository } from "../archive/ArchiveRepository.js";
import type { ArchiveStore } from "../archive/ArchiveStore.js";

const { ConfigManager } = await import("../config/ConfigManager.js");
const { AttachmentSource } = await import("../submissions/Attachment.js");
const { AuthorType } = await import("../submissions/Author.js");
const { ArchiveEntry } = await import("../archive/ArchiveEntry.js");
const { ArchiveChannel } = await import("../archive/ArchiveChannel.js");
const { ArchiveSearchIndex } = await import("../archive/ArchiveSearchIndex.js");
const { deduplicateAttachmentNames } = await import("../utils/attachments/FileNames.js");
const { RepositoryConfigs } = await import("../archive/RepositoryConfigs.js");

export async function archiveFixture(folder: string) {
    const id = "1500000000000000101";
    const ref = { id: "150000000000000001", name: "Redstone", code: "RC", category: "Logic", position: 1,
        description: "Test devices", path: "RC_Redstone" };
    const item = { id, code: "RC007", path: "RC007_One-bit_indicator" };
    const channelFolder = path.join(folder, ref.path);
    const entryFolder = path.join(channelFolder, item.path);
    await fs.mkdir(path.join(entryFolder, "attachments"), { recursive: true });
    await fs.mkdir(path.join(entryFolder, "images"), { recursive: true });
    const channel = ArchiveChannel.newFromReference(ref, channelFolder);
    channel.getData().entries.push(item);
    channel.getData().currentCodeId = 7;
    await channel.savePrivate();
    const author: Author = { type: AuthorType.DiscordInGuild, id: "150000000000000002", username: "aya", displayName: "水 · Aya", iconURL: "" };
    const archivedAt = 1750000000000, updatedAt = archivedAt + 1234;
    function upload(n: number, name: string): Attachment {
        const key = String(150000000000000100n + BigInt(n));
        return { id: key, name, url: `https://cdn.discordapp.com/attachments/${id}/${key}/${name}`, description: "",
            timestamp: archivedAt, source: AttachmentSource.MessageAttachment, author,
            contentType: name.endsWith(".zip") ? "application/zip" : "application/octet-stream", canDownload: true };
    }
    const session = { path: ".", containerVersion: 1, appVersion: "0.0.2", shape: "Light" as const,
        timelines: 1, maxTick: 3, scriptFiles: 0, schematics: 0 };
    const files: Attachment[] = [
        { ...upload(1, "indicator.litematic"), litematic: { version: "26.4.1", size: "2x2x1" } },
        { ...upload(2, "timeline.zip"), creaSessions: [session], downloadUrl: upload(2, "timeline.zip").url + "?ex=1&hm=expired" },
        { ...upload(3, "world.crea.zip"), wdl: { version: "1.21.1" }, wdls: [{ path: "Lamp", version: "1.21.1" }] },
        upload(4, "notes.zip"),
        { ...upload(5, "timeline.crea.zip"), creaSessions: [session] },
    ];
    const attachments = deduplicateAttachmentNames(files, "RC007_");
    for (const file of attachments) file.path = "attachments/" + file.name;
    const styles = { description: { depth: 1, headerText: "Description" } };
    const preview = "https://capi.llamamc.org/archives/preview.png?p=private-display-link";
    const data: ArchiveEntryData = {
        ...item, name: "One-bit 🦙", reservedCodes: ["IS004", "RC007"], pastPostThreadIds: ["150000000000000012"],
        authors: [author], endorsers: [], tags: [{ id: "150000000000000009", name: "Tested" }],
        images: [{ ...upload(6, "preview.png"), path: "images/preview.png", width: 64, height: 64, alt: "Lamp", contentType: "image/png", processedUrl: preview }],
        attachments, records: { description: "A lever switches the lamp." }, styles,
        references: [], author_references: [], archivedAt, updatedAt, num_comments: 0,
        post: { forumId: ref.id, threadId: "150000000000000012", threadURL: "https://discord.com/channels/1/150000000000000012",
            thumbnailURL: preview, continuingMessageIds: [], uploadMessageId: "150000000000000013" },
        versionRange: { tested: "26.4.1", source: "Tested in 26.4.1" }, relations: [{ kind: "derived-from", code: "RC005" }],
    };
    const entry = new ArchiveEntry(data, entryFolder);
    await entry.savePrivate();
    const config = new ConfigManager(path.join(folder, "config.json"));
    config.setConfig(RepositoryConfigs.POST_STYLE, styles);
    const repo = { assertLockHeld() {}, getGit: () => undefined } as unknown as ArchiveRepository;
    const store = { getChannelReferences: async () => [ref] } as unknown as ArchiveStore;
    const index = new ArchiveSearchIndex(folder, repo, store, config);
    // A matching cache lets the real index builder run without calling an external embedder.
    await fs.writeFile(path.join(folder, "embeddings.json"), JSON.stringify([{ identifier: item.code, updated_at: updatedAt, embedding: "AA==" }]));
    await index.build();
    return { channel, entry, data, files, entryFolder, index, indexPath: path.join(folder, "persistent.idx") };
}
