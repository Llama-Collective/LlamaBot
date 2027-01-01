import "../testing/nativeStubs.js";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { deserializePersistentIndex, serializePersistentIndex } from "../utils/PersistentIndexUtils.js";
const { archiveFixture } = await import("../testing/ArchiveFixture.js");
const { commitCopy } = await import("../crea/CreaPublish.js");
const { ArchiveEntry, entryHistory } = await import("./ArchiveEntry.js");
const { makeEntryReadMe } = await import("./ReadMeMaker.js");
const { getAttachmentsFromText } = await import("../utils/attachments/AttachmentSources.js");
const { getFileKey } = await import("../utils/attachments/FileNames.js");

async function example(t: TestContext) {
    const folder = await fs.mkdtemp(path.resolve(".archive-client-"));
    t.after(() => fs.rm(folder, { recursive: true, force: true }));
    return { ...await archiveFixture(folder), folder };
}

test("an uploaded Crea session stays an ordinary GitHub attachment. Only a real world has legacy wdl", async t => {
    const { entry, data, files, channel } = await example(t);
    const text = await fs.readFile(entry.getDataPath(), "utf8");
    const published = JSON.parse(text);
    assert.doesNotMatch(text, /capi\.llamamc\.org|crea_record|thumbnailURL|processedUrl|private-display-link|expired|crea\/session/);
    assert.deepEqual(published.attachments.map((item: { name: string }) => item.name), [
        "RC007_indicator.litematic", "RC007_timeline.crea.zip", "RC007_world.zip", "RC007_notes.zip", "RC007_timeline_1.crea.zip",
    ]);
    for (const file of published.attachments) {
        assert.equal(file.path, "attachments/" + file.name);
        assert.equal(file.source, "MessageAttachment");
        assert.equal(file.canDownload, true);
        assert.equal(typeof file.id, "string");
        assert.equal(typeof file.timestamp, "number");
        assert.ok(file.url.startsWith("https://cdn.discordapp.com/attachments/"));
    }
    assert.equal(published.attachments[1].url, files[1].url);
    assert.equal(published.attachments[1].creaSessions[0].maxTick, 3);
    assert.deepEqual(published.attachments.filter((file: { wdl?: unknown }) => file.wdl).map((file: { name: string }) => file.name), ["RC007_world.zip"]);
    assert.equal(published.attachments[2].wdl.version, "1.21.1");
    assert.equal(published.attachments[2].wdls[0].path, "Lamp");
    assert.ok(published.attachments[2].url.endsWith("/world.crea.zip"));
    assert.equal(files[2].name, "world.crea.zip", "A misleading source filename is preserved on Discord");
    assert.equal(published.attachments[0].litematic.size, "2x2x1");
    assert.equal(data.attachments[1].downloadUrl, files[1].downloadUrl, "Do not mutate the bot's live source");
    assert.equal(published.images[0].path, "images/preview.png");
    assert.equal(published.post.threadId, data.post?.threadId);
    assert.equal(published.records.description, data.records.description);
    assert.equal(published.code, channel.getData().entries[0].code);
    assert.ok(Array.isArray(published.author_references));
    assert.equal(published.path, undefined);
    const readme = makeEntryReadMe(data, [], data.styles);
    assert.match(readme, /images\/preview\.png\?raw=1/);
    assert.match(readme, /\(attachments\/RC007_timeline\.crea\.zip\)/);
    assert.doesNotMatch(readme, /capi\.llamamc\.org|private-display-link|crea\/session/);
});

test("only selected images back description links, even when a comment saved the same upload", async t => {
    const { data, entry } = await example(t);
    const selected = data.images[0];
    const signed = selected.url.replace("cdn.discordapp.com", "media.discordapp.net") + "?ex=10&hm=11";
    const other = signed.replace(selected.id, "150000000000000999");
    const description = `[Preview](${signed}) and [another view](${other}).`;
    data.records.description = description;
    const sender = data.authors[0];
    const attachments = getAttachmentsFromText(`[Comment view](${other})`, [], 1, sender);
    assert.equal(attachments.length, 1);
    const file = attachments[0];
    file.path = "comments_attachments/" + getFileKey(file);
    const upload = { ...selected, path: "comments_attachments/" + getFileKey(selected) };
    const comment = { id: "1", sender, timestamp: 1, content: `[Comment view](${other})`, attachments: [file, upload] };
    const [post, replies] = makeEntryReadMe(data, [comment], {}).split("## Comments");
    assert.ok(post.includes(`[Preview](images/preview.png) and [another view](${other}).`));
    assert.doesNotMatch(post, /comments_attachments|figures\//);
    assert.ok(replies.includes(`[Comment view](${file.path})`));
    assert.ok(replies.includes(`src="${upload.path}?raw=1"`));
    assert.equal(comment.content, `[Comment view](${other})`);
    data.images = [];
    Object.assign(data, { figures: [{ url: selected.url, path: "figures/old.png" }] });
    const removed = makeEntryReadMe(data, [], {});
    assert.ok(removed.includes(description));
    assert.doesNotMatch(removed, /<img|figures\/|images\//);
    await entry.savePrivate();
    const saved = JSON.parse(await fs.readFile(entry.getDataPath(), "utf8"));
    assert.equal(saved.records.description, description);
    assert.deepEqual(saved.images, []);
    assert.equal(Object.hasOwn(saved, "figures"), false);
});

test("an unselected image can be linked without embedding it in the README", async t => {
    const { data } = await example(t);
    const chosen = data.images[0].url;
    const other = "https://example.org/unselected.png";
    data.records.description = [
        `![Lamp](${chosen}) and ![Another](${other}).`,
        `![Example][other] and [ordinary link](https://example.org/).`,
        `\`![Another](${other})\` <img src="${other}">`,
        `[![Detail](${other})](${chosen} "Preview")`,
        `> ![Side\n> view](${other})`,
        `\\![Literal](${other}) and **![Literal](${other})**.`,
        `[other]: ${other}`,
    ].join("\n\n");
    const readme = makeEntryReadMe(data, [], {});
    assert.ok(readme.includes(`![Lamp](images/preview.png) and [Another](${other}).`));
    assert.ok(readme.includes("[Example][other] and [ordinary link](https://example.org/)."));
    assert.ok(readme.includes(`\`![Another](${other})\``));
    assert.ok(!readme.includes(`<img src="${other}">`));
    assert.ok(readme.includes('[Detail](images/preview.png "Preview")'));
    assert.ok(readme.includes(`> [Side\n> view](${other})`));
    assert.ok(readme.includes(`\\![Literal](${other}) and **[Literal](${other})**.`));
});

test("only copied Discord uploads yield to the archive path, explicit mirrors and link-only entries survive", async t => {
    const { entry, data } = await example(t);
    const mirror = "https://example.org/download/schematic";
    const source = "https://media.discordapp.net/attachments/1/2/media.zip?ex=22";
    data.attachments[0].downloadUrl = mirror;
    data.attachments[2].downloadUrl = source;
    delete data.attachments[2].path;
    data.attachments[3].downloadUrl = source;
    data.attachments[3].canDownload = false;
    data.images[0].downloadUrl = source;
    await entry.savePrivate();
    const { images, attachments } = JSON.parse(await fs.readFile(entry.getDataPath(), "utf8"));
    assert.equal(images[0].downloadUrl, undefined);
    assert.equal(attachments[0].downloadUrl, mirror);
    assert.equal(attachments[1].downloadUrl, undefined);
    assert.equal(attachments[2].downloadUrl, source);
    assert.equal(attachments[3].downloadUrl, source);
    assert.equal(data.images[0].downloadUrl, source);
});

test("a shared testing export and a user attachment never overwrite or enumerate one another", async t => {
    const { entry, entryFolder, data, indexPath, index } = await example(t);
    const before = await fs.readFile(indexPath);
    const attached = path.join(entryFolder, data.attachments[1].path!);
    await fs.writeFile(attached, "user upload");
    const prior = await fs.readFile(entry.getDataPath());
    const paths: string[][] = [];
    const target = {
        withLock: work => work(), entryOf: async () => ({ folder: entryFolder, code: data.code }),
        commitAndPush: async (_message, names) => { paths.push(names.map(file => path.relative(entryFolder, file))); return true; },
    } satisfies Parameters<typeof commitCopy>[0];
    const first = { format: "crea-index/1", timelines: [] };
    await commitCopy(target, data.id, { zip: Buffer.from("approved shared session"), index: first });
    assert.deepEqual(paths, [["crea/session.crea.zip", "crea/index.json"]]);
    const replacement = { ...first, timelines: [{ branch: 2 }] };
    await commitCopy(target, data.id, { zip: Buffer.from("later shared session"), index: replacement });
    assert.deepEqual(paths[1], paths[0]);
    const published = await fs.readFile(path.join(entryFolder, "crea/index.json"), "utf8");
    assert.deepEqual(JSON.parse(published), replacement);
    assert.deepEqual(await fs.readFile(entry.getDataPath()), prior);
    assert.equal(await fs.readFile(attached, "utf8"), "user upload");
    data.attachments.splice(1, 1);
    await entry.savePrivate();
    await index.build();
    assert.equal(await fs.readFile(path.join(entryFolder, "crea/session.crea.zip"), "utf8"), "later shared session");
    assert.deepEqual(await fs.readFile(indexPath), before);
});

test("a legacy timestamp-only entry keeps third-party data and still indexes without new bot fields", async t => {
    const { entry, entryFolder, index, indexPath, data, folder, channel } = await example(t);
    const prior = JSON.parse(await fs.readFile(entry.getDataPath(), "utf8"));
    delete prior.updatedAt;
    delete prior.archivedAt;
    delete prior.reservedCodes;
    delete prior.pastPostThreadIds;
    prior.timestamp = data.updatedAt;
    prior.siteExtension = { alt: "Lamp" };
    prior.images[0].processedUrl = data.images[0].processedUrl;
    prior.post.thumbnailURL = "https://cdn.discordapp.com/attachments/1/2/old.png";
    await fs.writeFile(entry.getDataPath(), JSON.stringify(prior));
    const disk = await ArchiveEntry.fromFolder(entryFolder);
    assert.ok(disk);
    assert.deepEqual(entryHistory(disk.getData()), { codes: ["RC007"], threads: [prior.post.threadId] });
    assert.deepEqual(entryHistory(data), { codes: ["IS004", "RC007"], threads: [prior.post.threadId] });
    const { IndexManager } = await import("./IndexManager.js");
    const lookup = await new IndexManager({} as never, {
        iterateAllEntries: async (visit: (...args: unknown[]) => Promise<void>) =>
            visit(disk, channel.getData().entries[0], { path: "RC_Redstone" }),
    } as never, folder).buildArchiveIndex();
    assert.equal(lookup.codeToId.get("RC007"), data.id);
    assert.equal(lookup.threadToId.get(prior.post.threadId), data.id);
    disk.getData().num_comments++;
    await disk.savePrivate();
    const after = JSON.parse(await fs.readFile(entry.getDataPath(), "utf8"));
    assert.deepEqual(after.siteExtension, prior.siteExtension);
    assert.equal(after.post.thumbnailURL, prior.post.thumbnailURL);
    assert.equal(after.images[0].processedUrl, undefined);
    assert.equal(after.timestamp, prior.timestamp);
    await index.build();
    const decoded = deserializePersistentIndex(Uint8Array.from(await fs.readFile(indexPath)).buffer);
    assert.deepEqual(decoded.channels[0].entries[0].codes, ["RC007"]);
    assert.equal(decoded.channels[0].entries[0].archived_at, data.updatedAt);
    assert.equal(decoded.updated_at, data.updatedAt);
});

test("persistent.idx keeps v1 byte order, UTF-8, dates, aliases, paths and bounded references", async t => {
    const { indexPath, data } = await example(t);
    const bytes = await fs.readFile(indexPath);
    const decoded = deserializePersistentIndex(Uint8Array.from(bytes).buffer);
    // Verified against the legacy writer (8b09e37) and the website's v1 reader and writer (849bead).
    // A paired change to the local encoder and decoder must not hide a wire format regression.
    const expected = [
        "0001000001977420e0d20100060054657374656401000a00e6b0b420c2b720417961010005004c6f676963360000007b",
        "226465736372697074696f6e223a7b226465707468223a312c2268656164657254657874223a22446573637269707469",
        "6f6e227d7d02005243080052656473746f6e650c005465737420646576696365730000010000000b0052435f52656473",
        "746f6e65010000001300313530303030303030303030303030303130310b0052433030372c49533030340c004f6e652d",
        "62697420f09fa6990100000001000000000001977420e0d2000001977420dc00170052433030375f4f6e652d6269745f",
        "696e64696361746f721200696d616765732f707265766965772e706e67",
    ].join("");
    assert.equal(bytes.toString("hex"), expected);
    assert.equal(bytes.readUInt16BE(), 1);
    assert.equal(bytes.readBigUInt64BE(2), BigInt(data.updatedAt));
    assert.equal(bytes.readUInt16LE(10), 1);
    assert.equal(bytes.readUInt16LE(12), 6);
    assert.deepEqual(decoded.all_authors, ["水 · Aya"]);
    assert.deepEqual(decoded.all_tags, ["Tested"]);
    const row = decoded.channels[0].entries[0];
    assert.deepEqual(row, { id: data.id, name: data.name, codes: ["RC007", "IS004"], authors: [0], tags: [0],
        archived_at: data.archivedAt, updated_at: data.updatedAt, path: "RC007_One-bit_indicator", main_image_path: "images/preview.png" });
    assert.deepEqual(Buffer.from(serializePersistentIndex(decoded)), bytes);
    assert.throws(() => serializePersistentIndex({ ...decoded, all_authors: ["水".repeat(22_000)] }), /persistent.idx v1/);
    assert.throws(() => serializePersistentIndex({ ...decoded, all_tags: [] }), /reference/);
    assert.throws(() => serializePersistentIndex({ ...decoded, all_categories: Array(65_536).fill("") }), /length/);
});

test("the commit and announcement diff notices visible media edits while ignoring renewed CDN signatures", async t => {
    const { generateCommitMessage, getChanges } = await import("../utils/EntryChanges.js");
    const { data } = await example(t);
    const latest = structuredClone(data);
    latest.attachments[0].url += "?ex=fresh";
    assert.equal(generateCommitMessage(data, latest), "No changes");
    latest.attachments.reverse();
    assert.equal(generateCommitMessage(data, latest), "Updated attachments");
    latest.attachments.reverse();
    latest.attachments[0].hash = "a".repeat(64);
    assert.ok(getChanges(data, latest).attachments);
    delete latest.attachments[0].hash;
    latest.attachments[0].description = "Edited instructions";
    assert.ok(getChanges(data, latest).attachments);
    latest.images[0].alt = "A lit lamp";
    assert.equal(generateCommitMessage(data, latest), "Updated images and updated attachments");
});

test("editing an existing blank section records an update, including when it is cleared", async t => {
    const { generateCommitMessage } = await import("../utils/EntryChanges.js");
    const { data } = await example(t);
    const blank = { ...data, records: { description: "" } };
    assert.equal(generateCommitMessage(blank, data), "Updated description");
    assert.equal(generateCommitMessage(data, blank), "Updated description");
    assert.equal(generateCommitMessage(blank, { ...blank, records: {} }), "Removed description");
});

test("a transient error looking up a recent archive announcement cannot post a duplicate", async t => {
    const { ArchiveLog } = await import("../guild/ArchiveLog.js");
    const { ChannelType, RESTJSONErrorCodes } = await import("discord.js");
    const { GuildConfigs } = await import("../config/GuildConfigs.js");
    const { fakeGuild } = await import("../testing/FakeGuild.js");
    const { data } = await example(t);
    const holder = fakeGuild(["aiAnnouncements"]);
    holder.getConfigManager().setConfig(GuildConfigs.LOGS_CHANNEL_ID, "logs");
    const log = new ArchiveLog(holder);
    const posts: unknown[] = [], edits: unknown[] = [];
    let error: Error | undefined;
    const previous = { id: "message", edit: async (payload: unknown) => { edits.push(payload); } };
    const channel = { id: "logs", isTextBased: () => true,
        messages: { fetch: async () => { if (error) throw error; return previous; } },
        send: async (payload: unknown) => { posts.push(payload); return previous; },
    };
    Object.assign(holder, {
        getSchemaStyles: () => data.styles,
        getGuild: () => ({ channels: { fetch: async (id: string) => id === "logs" ? channel :
            id === data.id ? { url: "https://discord.com/channels/1/2" } : { name: "Devices", type: ChannelType.GuildForum } } }),
    });
    data.images = [];
    const update = { ...data, records: { description: "New text" } };
    await log.logUpdate(undefined, data);
    error = new Error("Discord unavailable");
    await assert.rejects(log.logUpdate(data, update), /Discord unavailable/);
    assert.equal(posts.length, 1);
    error = undefined;
    await log.logUpdate(data, update);
    assert.equal(edits.length, 1);
    assert.match(JSON.stringify(edits), /Updated Description/);
    error = Object.assign(new Error("gone"), { code: RESTJSONErrorCodes.UnknownMessage });
    await log.logUpdate(data, update);
    assert.equal(posts.length, 2);
});
