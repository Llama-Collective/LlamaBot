import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { holdTemporary, privateDirectory, removePrivateDirectory } from "../utils/SafePath.js";
import { evictTemporaryFiles, TEMPORARY_LIFETIME } from "./TemporaryFiles.js";

test("expired scratch jobs are removed without following links or reaching drafts, selected files, archives, active jobs or Crea saves", async t => {
    const root = await fs.mkdtemp(path.resolve(".test-temp-"));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    const sub = "submissions/1500000000000000000/";
    const atomic = ".tmp-" + randomUUID();
    const expired = [sub+"temp/compare-pQ12a0", sub+"temp/review-123456", sub+"temp/optimize-abcdef",
        sub+"attachments/relay-ABC123", sub+"downloaded_images/image-4bs58q",
        "conversation-TaC353", "zip-preview-abc123", "discord-image-temp/post-T3b3t1"];
    const untouched = [sub+"crea-testing/review-123456", "archive/compare-pQ12a0", sub+"temp/review-keep",
        sub+"temp/review-1234567", sub+"attachments/review-123456", sub+"revisions/1500000000000000001",
        sub+".prepare-crea-ABC123", sub+"processed_images/image-123456", "conversations", "submissions/not-a-thread/temp/review-123456"];
    for (const name of [...expired, ...untouched]) {
        await fs.mkdir(path.join(root, name), {recursive: true});
        await fs.writeFile(path.join(root, name, "saved.txt"), "test");
    }
    const revision = path.join(root, sub, "revisions", atomic);
    await fs.writeFile(revision, "interrupted");
    const file = path.join(root, sub, "attachments", "author.zip");
    await fs.writeFile(file, "real file");
    const active = await privateDirectory(path.join(root, sub+"temp"), "review-");
    const held = path.join(root, sub, "attachments", ".tmp-" + randomUUID());
    await fs.writeFile(held, "in progress");
    const release = holdTemporary(held);
    const link = path.join(root, sub, "temp/review-ZZZZZZ");
    await fs.symlink(path.join(root, "archive"), link);
    assert.equal(await evictTemporaryFiles(root), 0);
    const later = Date.now() + TEMPORARY_LIFETIME + 1000;
    assert.equal(await evictTemporaryFiles(root, later), expired.length+1);
    for (const name of expired) await assert.rejects(fs.access(path.join(root, name)), {code:"ENOENT"});
    await assert.rejects(fs.access(revision), {code:"ENOENT"});
    for (const name of untouched) assert.equal(await fs.readFile(path.join(root, name, "saved.txt"),"utf8"),"test");
    assert.ok((await fs.lstat(link)).isSymbolicLink());
    assert.equal(await fs.readFile(file, "utf8"), "real file");
    assert.equal(await fs.readFile(held, "utf8"), "in progress");
    assert.ok((await fs.stat(active)).isDirectory());
    release();
    await removePrivateDirectory(active);
    assert.equal(await evictTemporaryFiles(root, later), 1);
    assert.equal(await evictTemporaryFiles(root, later), 0);
});
