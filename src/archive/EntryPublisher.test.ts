import "../testing/nativeStubs.js";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { test, type TestContext } from "node:test";
import sharp from "sharp";
import { ChannelType, RESTJSONErrorCodes } from "discord.js";
import { fakeGuild } from "../testing/FakeGuild.js";
import { GuildConfigs } from "../config/GuildConfigs.js";
import { ArchiveChannel } from "./ArchiveChannel.js";
import { ArchiveEntry, type ArchiveEntryData } from "./ArchiveEntry.js";
import { IgnoredUpdates } from "./IgnoredUpdates.js";
import { AttachmentSource } from "../submissions/Attachment.js";
import { AuthorType } from "../submissions/Author.js";
import type { Submission } from "../submissions/Submission.js";
import { SubmissionConfigs } from "../submissions/SubmissionConfigs.js";
import { RepositoryConfigs } from "./RepositoryConfigs.js";

const { EntryPublisher } = await import("./EntryPublisher.js");

async function fixture(t: TestContext) {
    const root = await fs.mkdtemp(path.resolve(".test-publish-"));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    const holder = fakeGuild();
    holder.getConfigManager().setConfig(GuildConfigs.GITHUB_REPO_URL, "https://github.com/example/archive");
    const channelRef = { id: "forum", name: "Devices", code: "D", category: "Archive", path: "devices", description: "", position: 0 };
    const entryRef = { id: "submission", code: "D001", path: "D001_Sorter" };
    const folder = path.join(root, channelRef.path, entryRef.path);
    await fs.mkdir(path.join(folder, "attachments"), {recursive: true});
    await fs.writeFile(path.join(folder, "attachments/world.txt"), "file");
    const channel = ArchiveChannel.newFromReference(channelRef, path.dirname(folder));
    channel.getData().entries.push(entryRef);
    await channel.savePrivate();
    const data: ArchiveEntryData = {
        id: entryRef.id, code: entryRef.code, name: "Sorter", reservedCodes: [], pastPostThreadIds: [],
        images: [], authors: [], endorsers: [], tags: [], records: { description: "Sorter" }, styles: {},
        archivedAt: 1, updatedAt: 1, num_comments: 0, references: [], author_references: [],
        post: { forumId: "forum", threadId: "post", threadURL: "https://discord.com/channels/1/post", continuingMessageIds: [], uploadMessageId: "old" },
        attachments: [{ id: "file", name: "world.txt", path: "attachments/world.txt", canDownload: true,
            author: { type: AuthorType.Unknown, username: "Tester" }, timestamp: 1, description: "", url: "",
            contentType: "text/plain", source: AttachmentSource.MessageAttachment, hash: "a".repeat(64) }],
    };
    const entry = new ArchiveEntry(data, folder);
    await entry.savePrivate();
    const events: string[] = [];
    const client = { user: { id: "bot" } };
    const calls = { threadError: undefined as Error | undefined, uploadError: undefined as Error | undefined, failEdit: false, failUpload: false, failImages: false };
    const archive = (name: string) => ({
        archived: true,
        async setArchived(value: boolean) { this.archived = value; events.push(name + (value ? " closed" : " opened")); },
    });
    const starter = { id: "post", author: client.user, content: "", edit: async ({ content }: { content: string }) => {
        events.push("edit");
        if (calls.failEdit) throw new Error("edit failed");
        starter.content = content;
    } };
    const thread = {
        ...archive("post"), client, id: "post", name: "D001 Sorter", url: data.post!.threadURL, parentId: "forum",
        setAppliedTags: async () => {}, fetchStarterMessage: async () => {
            if (calls.failImages) { calls.failImages = false; throw new Error("image lookup failed"); }
            return starter;
        },
        send: async () => ({ id: "continued" }),
    };
    const forum = {
        id: "forum", type: ChannelType.GuildForum, availableTags: [],
        threads: {
            fetch: async () => { if (calls.threadError) throw calls.threadError; return thread; },
            create: async () => {
                events.push("create");
                return { ...thread, id: "replacement", url: "https://discord.com/channels/1/replacement", archived: false };
            },
        },
    };
    const oldUpload = { id: "old", author: client.user, guildId: holder.getGuildId(), channelId: data.id,
        attachments: new Map(), delete: async () => { events.push("retire old"); } };
    const upload = {
        ...archive("upload"), client, id: data.id, name: data.name, isTextBased: () => true, isThread: () => true,
        messages: { fetch: async () => { if (calls.uploadError) throw calls.uploadError; return oldUpload; } },
        send: async () => {
            events.push("upload");
            if (calls.failUpload) throw new Error("upload failed");
            return { id: "new", attachments: new Map() };
        },
    };
    const repo = { requireGit: () => ({ add: async () => {} }), assertLockHeld: () => {}, getBranchName: () => "archive",
        withRepoLock: (work: () => Promise<unknown>) => work(), commitAndPush: async () => { events.push("commit"); },
        getConfigManager: () => holder.getConfigManager() };
    const store = {
        getChannelReferences: async () => [channelRef], updateEntryReadme: async () => "readme", iterateAllEntries: async () => {},
        findEntryBySubmissionId: async () => ({ channel, channelRef, entry, entryRef, entryIndex: 0 }),
    };
    Object.assign(holder, {
        getGuild: () => ({ id: holder.getGuildId(), channels: { fetch: async (id: string) => id === forum.id ? forum : upload } }),
        getGuildFolder: () => root, getSchemaStyles: () => ({}), getRepositoryManager: () => repo, getBot: () => ({ client }),
        onPostUpdate: async () => {},
    });
    const ignored = new IgnoredUpdates();
    const index = { setSubmissionIDForPostID: async () => { events.push("saved"); } };
    const dictionary = { invalidateArchiveIndex: () => {}, iterateEntries: async () => {} };
    const deps = [holder, root, repo, store, { build: async () => {} }, dictionary, index, ignored] as unknown as ConstructorParameters<typeof EntryPublisher>;
    const publisher = new EntryPublisher(...deps);
    const publish = (forceAttachmentUpload = false, next = data) => publisher.addOrUpdateEntryFromData(next, forum.id, { forceAttachmentUpload },
        async () => { events.push("copy"); });
    return { publish, thread, upload, calls, events, data, ignored, publisher, forum, holder, starter, root, folder };
}

test("publishing stores only selected images and never copies comment images into the post", async t => {
    const f = await fixture(t);
    const config = f.holder.getConfigManager();
    config.setConfig(GuildConfigs.BOT_FEATURES, ["archiveHealth", "reviewBoard"]);
    config.setConfig(SubmissionConfigs.ARCHIVE_CHANNEL_ID, f.forum.id);
    config.setConfig(SubmissionConfigs.RESERVED_CODES, [f.data.code]);
    config.setConfig(SubmissionConfigs.RELATIONS, [{ kind: "derived-from", code: "D002", at: 1, confirmedBy: "editor" }]);
    const url = "https://cdn.discordapp.com/attachments/100000000000000001/100000000000000002/view.jpg";
    const other = url.replace("002/", "003/");
    const signed = url.replace("cdn.discordapp.com", "media.discordapp.net") + "?ex=1&hm=2";
    const records = { description: `[Selected](${signed}) and [comment](${other})`, versions: "1.21+" };
    const image = { ...f.data.attachments[0], id: "100000000000000002", url, name: "renamed.png", path: "processed.png", contentType: "image/png" };
    config.setConfig(SubmissionConfigs.IMAGES, [image]);
    f.data.images = [{ ...image, path: "images/renamed.png" }];
    const png = await sharp({ create: { width: 800, height: 400, channels: 3, background: "#259950" } }).png().toBuffer();
    await fs.writeFile(path.join(f.root, image.path), png);
    const commentPath = "comments_attachments/100000000000000003-view.jpg";
    await fs.mkdir(path.join(f.folder, "comments_attachments"));
    await fs.writeFile(path.join(f.folder, commentPath), "comment bytes");
    const comments = JSON.stringify([{ id: "reply", sender: image.author, timestamp: 1, content: other,
        attachments: [{ ...image, id: "100000000000000003", path: commentPath, url: other }] }]);
    await fs.writeFile(path.join(f.folder, "comments.json"), comments);
    Object.assign(f.holder, {
        getDictionaryManager: () => ({ getDictionaryTermIndex: async () => undefined, getArchiveIndex: async () => undefined }),
        getDiscordServersDictionary: () => ({ getCachedServersWithFallback: async () => [] }),
    });
    const submission = {
        getId: () => f.data.id, getGuildHolder: () => f.holder, getConfigManager: () => config,
        getRevisionsManager: () => ({ getCurrentRevision: () => ({ id: "draft" }),
            getRevisionById: async () => ({ records, styles: {}, references: [] }) }),
        getSubmissionChannel: async () => f.upload, getProcessedImagesFolder: () => f.root,
    } as unknown as Submission;
    const publish = () => f.publisher.addOrUpdateEntryFromSubmission(submission, false, false);
    const { newEntryData, cover } = await publish();
    assert.ok(cover);
    const thumbnail = await sharp(cover).metadata();
    assert.deepEqual([thumbnail.format, thumbnail.width, thumbnail.height], ["png", 384, 192]);
    assert.ok(!Object.hasOwn(newEntryData, "cover"));
    assert.equal(newEntryData.num_comments, 1);
    assert.deepEqual(newEntryData.records, records);
    assert.deepEqual(newEntryData.images.map(file => file.path), ["images/renamed.png"]);
    assert.ok(f.starter.content.includes("[Selected](https://raw.githubusercontent.com/example/archive/refs/heads/archive/devices/D001_Sorter/images/renamed.png)"));
    assert.ok(f.starter.content.includes(`[comment](${other})`));
    assert.ok(f.events.indexOf("commit") < f.events.indexOf("retire old"));
    Object.assign(f.data, newEntryData);
    config.setConfig(GuildConfigs.BOT_FEATURES, []);
    config.setConfig(RepositoryConfigs.LFS_EXTENSIONS, ["png"]);
    const again = (await publish()).newEntryData;
    assert.ok(f.starter.content.includes("[Selected](https://media.githubusercontent.com/media/example/archive/refs/heads/archive/devices/D001_Sorter/images/renamed.png)"));
    assert.deepEqual(again.versionRange, { min: "1.21", source: "versions" });
    assert.deepEqual(again.relations, [{ kind: "derived-from", code: "D002" }]);
    assert.deepEqual(await fs.readdir(path.join(f.folder, "images")), ["renamed.png"]);
    assert.deepEqual(await fs.readFile(path.join(f.folder, "images/renamed.png")), png);
    assert.equal(await fs.readFile(path.join(f.folder, commentPath), "utf8"), "comment bytes");
    assert.equal(await fs.readFile(path.join(f.folder, "comments.json"), "utf8"), comments);
    assert.ok(!(await fs.readdir(f.folder)).includes("figures"));
    assert.equal(Object.hasOwn(JSON.parse(await fs.readFile(path.join(f.folder, "data.json"), "utf8")), "figures"), false);

    config.setConfig(GuildConfigs.BOT_FEATURES, ["archiveHealth", "reviewBoard"]);
    f.data.versionRange = { source: "manual", tested: "26.3" };
    const before = structuredClone(f.data.records);
    f.data.records = before;
    records.description += " Extra details.";
    assert.deepEqual((await publish()).newEntryData.versionRange, { source: "manual", tested: "26.3" });
    records.versions = "1.21.4+";
    assert.deepEqual((await publish()).newEntryData.versionRange, { min: "1.21.4", source: "versions" });
});

test("a temporary thread lookup failure cannot create a second post or replace archive files", async t => {
    const f = await fixture(t);
    f.calls.threadError = new Error("Discord unavailable");
    await assert.rejects(f.publish(), /Discord unavailable/);
    assert.deepEqual(f.events, []);
    assert.equal(f.ignored.has(f.data.id), false);
    f.calls.threadError = Object.assign(new Error("gone"), { code: RESTJSONErrorCodes.UnknownChannel });
    const result = await f.publish();
    assert.equal(result.newEntryData.post?.threadId, "replacement");
    assert.deepEqual(result.newEntryData.pastPostThreadIds, ["post", "replacement"]);
    assert.equal(f.events.filter(e => e === "create").length, 1);
});

test("a transient upload lookup error is distinct from a confirmed deletion", async t => {
    const f = await fixture(t);
    f.calls.uploadError = new Error("Discord unavailable");
    await assert.rejects(f.publish(), /Discord unavailable/);
    assert.deepEqual(f.events, []);
    f.calls.uploadError = Object.assign(new Error("gone"), { code: RESTJSONErrorCodes.UnknownMessage });
    const result = await f.publish();
    assert.equal(result.newEntryData.post?.uploadMessageId, "new");
    assert.equal(f.events.filter(e => e === "upload").length, 1);
    assert.ok(f.thread.archived && f.upload.archived);
});

for (const failure of ["failUpload", "failEdit"] as const) {
    test(`a failed republish (${failure}) restores both threads and keeps the old upload`, async t => {
        const f = await fixture(t);
        f.calls[failure] = true;
        await assert.rejects(f.publish(true), /upload failed|edit failed/);
        assert.equal(f.events.includes("retire old"), false);
        assert.ok(f.thread.archived && f.upload.archived);
        assert.equal(f.ignored.has(f.data.id), false);
    });
}

test("new bytes with the same filename replace an archive upload only after the post has been updated", async t => {
    const f = await fixture(t);
    const changed = structuredClone(f.data);
    changed.attachments[0].hash = "b".repeat(64);
    const result = await f.publish(false, changed);
    assert.equal(result.newEntryData.post?.uploadMessageId, "new");
    assert.ok(f.events.indexOf("edit") < f.events.indexOf("retire old"));
    assert.ok(f.events.indexOf("saved") < f.events.indexOf("retire old"));
    assert.ok(f.thread.archived && f.upload.archived);
});

test("an inconclusive lookup must not create a replacement archive thread", async t => {
    const f = await fixture(t);
    Object.assign(f.forum.threads, { fetch: async () => null });
    await assert.rejects(f.publish(), /could not confirm/);
    assert.deepEqual(f.events, []);
});

test("a failed image update cannot be silently recorded as a successful republish", async t => {
    const f = await fixture(t);
    f.calls.failImages = true;
    await assert.rejects(f.publisher.addOrUpdateEntryFromData(f.data, f.forum.id, { reprocessImages: true },
        async () => {}), /image lookup failed/);
    assert.ok(f.thread.archived);
    assert.ok(!f.events.includes("saved"));
});

test("a normal republish reuses the existing file and leaves active discussions open", async t => {
    const f = await fixture(t);
    f.thread.archived = f.upload.archived = false;
    const result = await f.publish();
    assert.equal(result.newEntryData.post?.uploadMessageId, "old");
    assert.deepEqual(f.events, ["copy", "edit", "saved"]);
});
