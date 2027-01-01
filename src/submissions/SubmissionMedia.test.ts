import "../testing/nativeStubs.js";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { test, type TestContext } from "node:test";
import type { ButtonInteraction } from "discord.js";
import { fakeGuild } from "../testing/FakeGuild.js";
import { getFileKey } from "../utils/attachments/FileNames.js";
import { SubmissionConfigs as C } from "./SubmissionConfigs.js";
import { AttachmentSource, type Attachment } from "./Attachment.js";
import { AuthorType } from "./Author.js";

const { Submission } = await import("./Submission.js");
const { SetImagesMenu } = await import("../components/menus/SetImagesMenu.js");
const { SetAttachmentsMenu } = await import("../components/menus/SetAttachmentsMenu.js");

function file(id: string, name: string): Attachment {
    return {
        id, name, canDownload: true, contentType: name.endsWith(".png") ? "image/png" : "text/plain",
        url: `https://cdn.discordapp.com/attachments/100/${id}/${name}?ex=1`,
        timestamp: 1, description: "Original", source: AttachmentSource.MessageAttachment,
        author: { type: AuthorType.Unknown, username: "Aya" },
    };
}

async function fixture(t: TestContext, images: boolean) {
    const folder = await fs.mkdtemp(path.resolve(".test-media-"));
    t.after(() => fs.rm(folder, { recursive: true, force: true }));
    const holder = fakeGuild(["panel"]);
    const refresh = t.mock.fn(async () => { throw new Error("Discord unavailable"); });
    Object.assign(holder, { getBot: () => ({ client: { rest: { post: refresh } } }) });
    const sub = new Submission(holder, "100", folder);
    const config = sub.getConfigManager();
    const key = images ? C.IMAGES : C.ATTACHMENTS;
    const saved = file("1", images ? "old.png" : "old.txt");
    saved.path = getFileKey(saved);
    const dir = images ? sub.getProcessedImagesFolder() : sub.getAttachmentFolder();
    await fs.mkdir(dir);
    const oldPath = path.join(dir, saved.path);
    await fs.writeFile(oldPath, "previous contents");
    config.setConfig(key, [saved]);
    await sub.save(true);
    const stored = async () => JSON.parse(await fs.readFile(path.join(folder, "submission.json"), "utf8"))[key.id];
    const edits: unknown[] = [];
    const interaction = {
        user: { id: "member" }, editReply: async (options: unknown) => { edits.push(options); },
    } as unknown as ButtonInteraction;
    return { sub, key, saved, config, dir, oldPath, stored, interaction, edits, refresh };
}

for (const images of [false, true]) {
    const kind = images ? "image" : "attachment";
    test(`a failed ${kind} replacement preserves the saved choice and its local file through autosave`, async t => {
        t.mock.method(console, "error", () => {});
        const { sub, saved, config, key, oldPath, stored, edits, interaction } = await fixture(t, images);
        const next = file("2", images ? "new.png" : "new.txt");
        if (images) await SetImagesMenu.setAndReply(sub, interaction, [next]);
        else await SetAttachmentsMenu.setAttachmentsAndSetResponse(sub, [next], interaction);
        assert.match(JSON.stringify(edits.at(-1)), /Failed to refresh/);
        assert.deepEqual(config.getConfig(key), [saved]);
        await sub.save(true);
        assert.deepEqual(await stored(), [saved]);
        assert.equal(await fs.readFile(oldPath, "utf8"), "previous contents");
        assert.equal(sub.imagesProcessing || sub.attachmentsProcessing, false);
    });

    test(`a cached ${kind} can be re-selected when Discord cannot refresh its expired URL`, async t => {
        const { sub, refresh, oldPath } = await fixture(t, images);
        if (images) await sub.processImages();
        else await sub.processAttachments();
        assert.equal(refresh.mock.callCount(), 0);
        assert.equal(await fs.readFile(oldPath, "utf8"), "previous contents");
    });
}

test("a saved replacement retires the old file only after its metadata is durable", async t => {
    const { sub, dir, oldPath, stored, saved, config } = await fixture(t, false);
    const replacement = file("2", "new.txt");
    await fs.writeFile(path.join(dir, getFileKey(replacement)), "new contents");
    const failed = t.mock.method(sub, "save", async () => { throw new Error("disk full"); });
    await assert.rejects(sub.processAttachments([replacement]), /disk full/);
    assert.deepEqual(config.getConfig(C.ATTACHMENTS), [saved]);
    assert.deepEqual(await stored(), [saved]);
    assert.equal(await fs.readFile(oldPath, "utf8"), "previous contents");
    assert.equal(replacement.path, undefined, "analysis does not mutate the picker's copy");
    failed.mock.restore();
    const next = await sub.processAttachments([replacement]);
    assert.equal(next[0].path, getFileKey(replacement));
    assert.deepEqual(await stored(), next);
    assert.deepEqual(await fs.readdir(dir), [getFileKey(replacement)]);
});

test("an interrupted Crea ZIP rename preserves the path in the last saved selection", async t => {
    const { sessionFiles, zipFixture } = await import("../testing/ZipFixture.js");
    const { sub, dir, config, stored } = await fixture(t, false);
    const legacy = file("3", "device.zip");
    legacy.path = getFileKey(legacy);
    const original = path.join(dir, legacy.path);
    const bytes = zipFixture(sessionFiles());
    await fs.writeFile(original, bytes);
    config.setConfig(C.ATTACHMENTS, [legacy]);
    await sub.save(true);
    const failed = t.mock.method(sub, "save", async () => { throw new Error("disk full"); });
    await assert.rejects(sub.processAttachments([legacy]), /disk full/);
    assert.deepEqual(await stored(), [legacy]);
    assert.deepEqual(await fs.readFile(original), bytes);
    failed.mock.restore();
    const [next] = await sub.processAttachments([legacy]);
    assert.equal(next.path, "3-device.crea.zip");
    assert.deepEqual(await fs.readFile(path.join(dir, next.path!)), bytes);
    assert.deepEqual(await fs.readdir(dir), [next.path]);
});

test("a pending download cannot expose a partial selection to autosave or race another editor", async t => {
    const { sub, config, saved, stored, oldPath } = await fixture(t, false);
    const started = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<void>();
    Object.assign(sub.getGuildHolder(), { getBot: () => ({ client: { rest: { post: async () => {
        started.resolve();
        await resume.promise;
        throw new Error("unavailable");
    } } } }) });
    t.mock.method(console, "error", () => {});
    const pending = sub.processAttachments([file("2", "two.txt")]);
    await started.promise;
    try {
        config.setConfig(C.NAME, "renamed");
        await sub.save(true);
        assert.deepEqual(await stored(), [saved]);
        assert.equal(await fs.readFile(oldPath, "utf8"), "previous contents");
        await assert.rejects(sub.processAttachments([]), /already being processed/);
        await assert.rejects(sub.publish(), /files to finish/);
    } finally {
        resume.resolve();
        await assert.rejects(pending, /Failed to refresh/);
    }
});
