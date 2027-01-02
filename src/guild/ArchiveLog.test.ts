import "../testing/nativeStubs.js";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { ChannelType, type AttachmentBuilder, type EmbedBuilder } from "discord.js";
import sharp from "sharp";
import { GuildConfigs } from "../config/GuildConfigs.js";
import { SubmissionConfigs as C } from "../submissions/SubmissionConfigs.js";
import { SubmissionStatus } from "../submissions/SubmissionStatus.js";
import type { Submission } from "../submissions/Submission.js";
import { fakeGuild } from "../testing/FakeGuild.js";
import { readEmbed } from "../ui/Messages.js";

const { archiveFixture } = await import("../testing/ArchiveFixture.js");
const { ArchiveLog } = await import("./ArchiveLog.js");
const { capturePostCover } = await import("./PostThumbnail.js");
const { EntryRemoval } = await import("../archive/EntryRemoval.js");
const { SubmissionPublishing } = await import("../submissions/SubmissionPublishing.js");

type Notice = { embeds: EmbedBuilder[], files: AttachmentBuilder[], attachments: unknown[] };

async function fixture(t: TestContext, merge = false) {
    const root = await fs.mkdtemp(path.resolve(".test-archive-log-"));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    const archive = await archiveFixture(path.join(root, "archive"));
    const { data } = archive;
    const holder = fakeGuild(merge ? ["aiAnnouncements"] : []);
    const config = holder.getConfigManager();
    config.setConfig(GuildConfigs.LOGS_CHANNEL_ID, "log");
    const sent: Notice[] = [], edits: Notice[] = [];
    const previous = { id: "message", edit: async (payload: Notice) => { edits.push(payload); } };
    const logChannel = {
        id: "log", isTextBased: () => true, attach: true,
        permissionsFor: () => ({ has: () => logChannel.attach }),
        messages: { fetch: async () => previous },
        send: async (payload: Notice) => { sent.push(payload); return previous; },
    };
    const forum = { name: "Devices", type: ChannelType.GuildForum, threads: { fetch: async () => null } };
    const thread = { url: "https://discord.com/channels/1/" + data.id };
    const log = new ArchiveLog(holder);
    Object.assign(holder, {
        getGuildFolder: () => root, getSchemaStyles: () => data.styles, onPostDelete: async () => {},
        getGuild: () => ({ members: { me: {} }, channels: { fetch: async (id: string) =>
            id === "log" ? logChannel : id === data.id ? thread : forum } }),
        logRetraction: log.logRetraction.bind(log),
    });
    const file = path.join(archive.entryFolder, data.images[0].path!);
    const image = (background: string) => sharp({ create: { width: 64, height: 32, channels: 3, background } }).png().toBuffer();
    await fs.writeFile(file, await image("#ff0080"));
    return { ...archive, root, holder, log, logChannel, config, sent, edits, file, image, thread };
}

function checkCover(payload: Notice, color: number) {
    const embed = readEmbed(payload.embeds[0]);
    assert.equal(embed.color, color);
    assert.equal(payload.files.length, 1);
    assert.equal(payload.files[0].description, "Lamp");
    assert.equal(embed.thumbnail?.url, "attachment://" + payload.files[0].name);
    assert.equal(payload.files[0].name, "archive-cover.png");
    const bytes = payload.files[0].attachment;
    assert.ok(Buffer.isBuffer(bytes));
    return bytes;
}

test("a retraction keeps the published cover after removal, without reading the newer draft or a dead Crea URL", async t => {
    const f = await fixture(t);
    const { config, data, holder, entry, channel } = f;
    config.setConfig(C.RETRACTION_REASON, "Needs a fix.");
    config.setConfig(C.IMAGES, [{ ...data.images[0], name: "draft.png", path: "different.png" }]);
    const repo = {
        requireGit: () => ({ rm: async () => {}, add: async () => {} }),
        withRepoLock: (work: () => Promise<unknown>) => work(),
        commitStaged: async () => {}, pushRecorded: async () => {},
    };
    const deps = [holder, repo, { findEntryBySubmissionId: async () => ({ entry, channel, entryIndex: 0 }) },
        { build: async () => {} }, { deleteSubmissionIDForPostID: async () => {} },
        { add: () => {}, remove: () => {} }] as unknown as ConstructorParameters<typeof EntryRemoval>;
    const removal = new EntryRemoval(...deps);
    Object.assign(holder, { getRepositoryManager: () => removal });
    const submission = { getId: () => data.id, getGuildHolder: () => holder, getConfigManager: () => config,
        save: async () => {}, statusUpdated: async () => {} } as unknown as Submission;
    await new SubmissionPublishing(submission).retract();
    await assert.rejects(fs.stat(f.entryFolder), { code: "ENOENT" });
    assert.equal(config.getConfig(C.STATUS), SubmissionStatus.RETRACTED);
    assert.equal(f.sent.length, 1);
    const notice = f.sent[0];
    const bytes = checkCover(notice, 0xff0000);
    const { data: pixels, info } = await sharp(bytes).raw().toBuffer({ resolveWithObject: true });
    assert.deepEqual([info.width, info.height, ...pixels.subarray(0, 3)], [64, 32, 255, 0, 128]);
    const embed = readEmbed(notice.embeds[0]);
    assert.equal(embed.description, "Needs a fix.");
    assert.equal(embed.url, f.thread.url);
    assert.match(embed.author!.name, /Retracted from Devices/);
    assert.doesNotMatch(JSON.stringify(embed), /preview\.png\?|draft\.png|retracted\.png/);
});

test("green additions and yellow merged updates replace or clear their cover, then republish separately after a retraction", async t => {
    const f = await fixture(t, true);
    const { log, sent, edits, data } = f;
    const before = await capturePostCover(f.entry);
    await log.logUpdate(undefined, data, undefined, before);
    assert.deepEqual(checkCover(sent[0], 0x00ff00), before);
    const changed = { ...data, name: "Updated device" };
    const next = await f.image("#0080ff");
    await log.logUpdate(data, changed, { message: "Updated the device" }, next);
    assert.equal(sent.length, 1);
    assert.deepEqual(checkCover(edits[0], 0xffff00), next);
    assert.deepEqual(edits[0].attachments, []);
    assert.match(readEmbed(edits[0].embeds[0]).description!, /Earlier in this update/);
    await log.logUpdate(changed, { ...changed, images: [] });
    assert.deepEqual(edits[1].files, []);
    assert.deepEqual(edits[1].attachments, []);
    assert.equal(readEmbed(edits[1].embeds[0]).thumbnail, undefined);
    await log.logRetraction(changed, "Fix", next);
    assert.deepEqual(checkCover(sent[1], 0xff0000), next);
    await log.logUpdate(undefined, changed, undefined, next);
    assert.deepEqual(checkCover(sent[2], 0x00ff00), next);
    assert.equal(edits.length, 2);
});

test("a spoiler, missing image, unrelated file or absent upload permission leaves a red text notice", async t => {
    const f = await fixture(t);
    const image = f.data.images[0];
    const png = await capturePostCover(f.entry);
    assert.ok(png);
    for (const path of ["images/missing.png", "comments_attachments/preview.png", "images/../preview.png", "images/link.png"]) {
        f.data.images = [{ ...image, path }];
        if (path === "images/link.png") await fs.symlink(f.file, f.entryFolder + "/" + path);
        assert.equal(await capturePostCover(f.entry), undefined);
    }
    f.data.images = [{ ...image, name: "SPOILER_preview.png" }];
    assert.equal(await capturePostCover(f.entry), undefined);
    await f.log.logRetraction(f.data, "", await capturePostCover(f.entry));
    f.data.images = [];
    await f.log.logRetraction(f.data, "");
    f.data.images = [image];
    await fs.writeFile(f.file, "bad image");
    assert.equal(await capturePostCover(f.entry), undefined);
    f.logChannel.attach = false;
    await f.log.logRetraction(f.data, "Reason", png);
    assert.equal(f.sent.length, 3);
    for (const notice of f.sent) {
        const embed = readEmbed(notice.embeds[0]);
        assert.equal(embed.color, 0xff0000);
        assert.equal(embed.thumbnail, undefined);
        assert.deepEqual(notice.files, []);
    }
    // A still-published entry can keep using its existing public image link.
    image.processedUrl = "https://example.org/selected.png";
    await f.log.logUpdate(undefined, f.data, undefined, png);
    assert.equal(readEmbed(f.sent[3].embeds[0]).thumbnail?.url, image.processedUrl);
    assert.deepEqual(f.sent[3].files, []);
});
