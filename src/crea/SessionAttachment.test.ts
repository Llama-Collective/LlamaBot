import "../testing/nativeStubs.js";
import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs/promises";
import { createServer } from "node:http";
import { createHash } from "node:crypto";
import path from "node:path";
import { Collection, type Message, type TextThreadChannel } from "discord.js";
import type { Bot } from "../Bot.js";
import { GuildConfigs } from "../config/GuildConfigs.js";
import type { ArchiveEntryData } from "../archive/ArchiveEntry.js";
import { AuthorType } from "../submissions/Author.js";
import { AttachmentSource, type Attachment } from "../submissions/Attachment.js";
import type { Candidate } from "../submissions/SubmissionState.js";
import type { Submission } from "../submissions/Submission.js";
import { ConfigManager } from "../config/ConfigManager.js";
import { fakeGuild } from "../testing/FakeGuild.js";
import { sessionFiles, worldLevel, zipFixture } from "../testing/ZipFixture.js";
import { findWorldsInZip, inspectAttachmentZip } from "../utils/WDLUtils.js";
import { canOptimizeWorld, getAttachmentCategory, isAttachmentViewable } from "../utils/attachments/AttachmentKinds.js";
import { analyzeAttachments, analyzeZip, checkedUploadName } from "../utils/attachments/AttachmentAnalysis.js";
import { processAttachments, relayUpload } from "../utils/attachments/AttachmentFiles.js";
import { getAllAttachments } from "../utils/attachments/AttachmentSources.js";
import { deduplicateAttachmentNames, editedFileName, getFileExtension, getFileKey, getFileNameWithoutExtension, sessionFileName, splitFileName } from "../utils/attachments/FileNames.js";
import { getAttachmentsSetMessage, getAttachmentDescriptionForMenus, getAttachmentPostMessage } from "../utils/attachments/AttachmentMessages.js";
import { postFileKind, replaceTargets } from "../candidates/CandidateRules.js";
import { sessionFileText } from "./SessionAttachment.js";

const { makeEntryReadMe } = await import("../archive/ReadMeMaker.js");
const { PostEmbed } = await import("../embed/PostEmbed.js");
const { previewableZips, recordZipPreview, zipPreviews } = await import("../candidates/ZipPreview.js");
const { SubmissionConfigs } = await import("../submissions/SubmissionConfigs.js");
const { SetAttachmentsMenu } = await import("../components/menus/SetAttachmentsMenu.js");

function attachment(name = "mystery.ZIP", id = "456"): Attachment {
    return {
        name, id, canDownload: true, description: "", url: `https://cdn.discordapp.com/attachments/123/${id}/${name}`,
        contentType: "application/zip", timestamp: 5000, source: AttachmentSource.MessageAttachment,
        author: { type: AuthorType.Unknown, username: "Tester" },
    };
}

test("recognizes a renamed session by index and layout, with no state, source or private text in its metadata", async () => {
    for (const stored of [true, false]) {
        const file = attachment();
        await analyzeZip(file, zipFixture(sessionFiles(), stored));
        assert.equal(getAttachmentCategory(file), "crea");
        assert.equal(file.name, "mystery.crea.zip");
        assert.ok(isAttachmentViewable(file));
        assert.ok(!canOptimizeWorld(file));
        assert.equal(file.wdl, undefined);
        assert.deepEqual(file.creaSessions, [{
            path: ".", containerVersion: 15, inputVersion: 66, appVersion: "0.0.2", shape: "Full",
            timelines: 2, maxTick: 2024, scriptFiles: 1, schematics: 1,
            tests: { batches: 2, fixtures: 1, unfinishedBatches: 1,
                results: { passed: 10, failed: 3, errors: 2, incomplete: 1, cancelled: 1 } },
        }]);
        const text = sessionFileText(file);
        assert.match(text, /Crea 0.0.2 · Full · 2 timelines · up to tick 2,024/);
        assert.match(text, /1 embedded schematic · 1 script file/);
        assert.match(text, /saved results 10 passed, 3 failed, 2 errors, 1 cancelled, 1 incomplete/);
        assert.doesNotMatch(text, /never execute|private|logic\.ts/);
    }
});

test("worlds still use level.dat, even with a misleading filename. Reanalysis clears stale classifications", async () => {
    const file = attachment("not-a-session.crea.zip");
    await analyzeZip(file, zipFixture(sessionFiles()));
    assert.equal(getAttachmentCategory(file), "crea");
    const zip = zipFixture({ "level.dat": worldLevel("1.20.5"), "inner.zip": zipFixture({ "level.dat": worldLevel("1.21.1") }) });
    await analyzeZip(file, zip);
    assert.deepEqual(file.wdls, await findWorldsInZip(zip));
    assert.equal(file.creaSessions, undefined);
    assert.equal(file.wdl?.version, "1.21.1, 1.20.5");
    assert.equal(getAttachmentCategory(file), "wdl");
    assert.ok(canOptimizeWorld(file));
    const sameName = attachment("not-a-session.zip");
    const published = deduplicateAttachmentNames([sameName, file], "IS04_");
    assert.deepEqual(published.map(item => item.name), ["IS04_not-a-session.zip", "IS04_not-a-session_1.zip"]);
    assert.equal(file.name, "not-a-session.crea.zip");
    await analyzeZip(file, zipFixture({ "other/manifest.json": '{"format":"not-crea"}', "pack.mcmeta": "{}" }));
    assert.equal(getAttachmentCategory(file), "other");
    assert.equal(file.wdl, undefined);
    assert.equal(file.wdls, undefined);
    assert.ok(!isAttachmentViewable(file));
});

test("a mixed folder and nested ZIP preserve session metadata separately and prevent whole-file optimization", async () => {
    const file = attachment();
    const zip = zipFixture({
        "export.zip": zipFixture(sessionFiles("", 0)),
        "world/level.dat": worldLevel("1.21.2"),
        ...sessionFiles("case/", 1),
        "case/assistant/artifacts/ignored.zip": "not a real zip", "__MACOSX/world/level.dat": "",
    });
    await analyzeZip(file, zip);
    assert.equal(file.wdls?.length, 1);
    assert.equal(file.wdl?.version, "1.21.2");
    assert.deepEqual(file.creaSessions?.map(row => [row.path, row.shape]), [["case", "Sparse"], ["export.zip", "Light"]]);
    assert.match(deduplicateAttachmentNames([file], "IS04_")[0].name, /\.crea\.zip$/);
    assert.equal(getAttachmentCategory(file), "crea");
    assert.equal(canOptimizeWorld(file), false);
    assert.match(sessionFileText(file), /2 Crea sessions · 4 timelines.*also 1 world download/);
});

test("ordinary, incomplete and corrupt ZIPs do not acquire valid session or world metadata", async () => {
    const file = attachment("something.crea.zip");
    const broken = sessionFiles();
    delete broken["timelines/4/inputs.json"];
    for (const invalid of [
        Buffer.from("not a zip"), zipFixture({ "manifest.json": '{"format":"crea-session"}' }), zipFixture(broken),
        zipFixture({ ...sessionFiles(), "manifest.json": '{"format":"resource-pack"}' }),
        zipFixture({ ...sessionFiles(), "session.json": "{}" }),
        zipFixture({ ...sessionFiles(), "timelines/manifest.json": '{"branches":[4,4]}' }),
        zipFixture({ ...sessionFiles(), "session.json": "a".repeat(4 * 1024 * 1024 + 1) }),
    ]) {
        await analyzeZip(file, invalid, true);
        assert.equal(getAttachmentCategory(file), "other");
        assert.equal(isAttachmentViewable(file), false);
    }
    await assert.rejects(inspectAttachmentZip(zipFixture({ "../manifest.json": "{}" })));
    await assert.rejects(inspectAttachmentZip(zipFixture({ "a/session.json": "{}", "a/./session.json": "{}" })), /Duplicate/);
});

test("malformed or inconsistent optional counters are omitted without advertising unverified successes", async () => {
    for (const tests of ["bad json",
        JSON.stringify({ fixtures: [], batches: [{ counts: [["passed", "99"]], results: { size: "1" } }] }),
        JSON.stringify({ fixtures: [], batches: [{ counts: [["passed", "9007199254740992"]], results: { size: "9007199254740992" } }] }),
        JSON.stringify({ fixtures: [], batches: [{ counts: [["unknown", "1"]], results: { size: "1" } }] }),
    ]) {
        const file = attachment();
        const files = sessionFiles();
        files["session.json"] = files["session.json"].replace("0.0.2", "@everyone");
        await analyzeZip(file, zipFixture({ ...files, "tests/manifest.json": tests }));
        assert.equal(getAttachmentCategory(file), "crea");
        assert.doesNotMatch(sessionFileText(file), /@|passed|saved results/);
    }
});

test("cached downloads are identified without another download, Minecraft version request or archive mutation", async () => {
    const folder = await fs.mkdtemp(path.join(process.cwd(), "attachment-test-"));
    try {
        const file = attachment();
        file.url = "https://example.invalid/cached.zip";
        const contents = zipFixture(sessionFiles());
        const local = path.join(folder, getFileKey(file));
        await fs.writeFile(local, contents);
        await processAttachments([file], folder, {} as Bot);
        assert.equal(getAttachmentCategory(file), "crea");
        assert.equal(file.size, contents.length);
        assert.equal(file.name, "mystery.crea.zip");
        assert.equal(file.path, "456-mystery.crea.zip");
        assert.deepEqual(await fs.readFile(path.join(folder, file.path)), contents);
        await assert.rejects(fs.access(local), { code: "ENOENT" });
        assert.equal(file.path, getFileKey(file));
        const again = attachment("mystery.zip");
        again.url = file.url;
        await processAttachments([again], folder, {} as Bot);
        assert.equal(again.name, file.name);
        assert.equal(again.path, file.path);
        assert.deepEqual(await fs.readdir(folder), [file.path]);
    } finally {
        await fs.rm(folder, { recursive: true, force: true });
    }
});

test("a cached schematic uses the digest of the actual download even if metadata parsing fails", async t => {
    const folder = await fs.mkdtemp(path.join(process.cwd(), "attachment-test-"));
    t.after(() => fs.rm(folder, { recursive: true, force: true }));
    t.mock.method(globalThis, "fetch", async () => Response.json([]));
    const file = attachment("legacy.litematic");
    file.path = getFileKey(file);
    for (const bytes of ["first", "newer"]) {
        await fs.writeFile(path.join(folder, file.path), bytes);
        await analyzeAttachments([file], folder);
        assert.equal(file.hash, createHash("sha256").update(bytes).digest("hex"));
    }
});

test("draft schematics stay on Discord and only published files get a direct viewer link", () => {
    const file = attachment("lamp.litematic");
    file.litematic = { version: "1.21", size: "2x2x1" };
    file.name = "indicator.litematic";
    const draft = getAttachmentsSetMessage([file]);
    assert.ok(draft.includes(file.url + " (indicator.litematic)"));
    assert.match(draft, /Download and open in \[Crea\]/);
    assert.doesNotMatch(draft, /botapi|\?url=/);
    assert.doesNotMatch(getAttachmentsSetMessage([attachment("notes.zip")]), /\[Crea\]/);
    const published = getAttachmentPostMessage(file, { githubLink: "https://raw.githubusercontent.com/o/r/main/lamp.litematic" });
    assert.match(published, /\[View\].*\?url=https%3A%2F%2Fraw\.githubusercontent\.com/);
});

test("the panel picker, Discord posts and README expose the session summary and a usable Crea link", async () => {
    const file = attachment("test.zip");
    file.path = "attachments/test.crea.zip";
    await analyzeZip(file, zipFixture(sessionFiles()));
    const world = attachment("world.zip", "789");
    await analyzeZip(world, zipFixture({ "level.dat": worldLevel("1.21") }));
    const set = getAttachmentsSetMessage([world, file]);
    assert.match(set, /\*\*Crea sessions:\*\*/);
    assert.match(set, /Download and open in \[Crea\]/);
    assert.doesNotMatch(set, /botapi|\?url=/);
    assert.match(set, /\*\*WDLs:\*\*/);
    assert.match(set, /saved results 10 passed/);
    assert.match(getAttachmentDescriptionForMenus(file), /2 timelines/);
    const direct = getAttachmentPostMessage(file, { githubLink: "https://media.githubusercontent.com/example/test.crea.zip" });
    assert.match(direct, /Open in Crea.*\?url=https%3A%2F%2Fmedia\.githubusercontent\.com/);
    assert.doesNotMatch(getAttachmentPostMessage(file, { githubLink: `https://example.org/${"a".repeat(501)}.zip` }), /renderer/);
    const entry = {
        id: "300000000000000002", code: "IS001", name: "Demo", authors: [], endorsers: [], tags: [], images: [],
        attachments: [file], records: {}, styles: {}, references: [], author_references: [], reservedCodes: [],
        pastPostThreadIds: [], archivedAt: 1, updatedAt: 1, num_comments: 0,
    } satisfies ArchiveEntryData;
    const readme = makeEntryReadMe(entry, [], {});
    assert.match(readme, /test\.crea\.zip\]\(attachments\/test\.crea\.zip\).*saved results 10 passed/);
    const holder = fakeGuild();
    holder.getConfigManager().setConfig(GuildConfigs.GITHUB_REPO_URL, "https://github.com/example/archive");
    Object.assign(holder, { getRepositoryManager: () => ({ getConfigManager: () => ({ getConfig: () => ["zip"] }) }) });
    const published = await PostEmbed.createAttachmentMessage(holder, entry, "main", "Archive/Example", null);
    assert.match(published, /### Crea sessions/);
    assert.match(published, /media\.githubusercontent\.com/);
    assert.match(published, /Crea 0\.0\.2 · Full/);
    assert.doesNotMatch(published, /WDLs|legacy|renderer/);
});

test("ZIP previews come only from actual Discord uploads and never adopt a file or change a dismissed candidate", async () => {
    const file = attachment(), id = file.id, mid = "4567";
    const attached = { ...file, size: 1024, spoiler: false };
    const files = new Collection([[id, attached],
        ["hidden", { ...attached, id: "hidden", spoiler: true }],
        ["big", { ...attached, id: "big", size: 40 * 1024 * 1024 }],
        ["other", { ...attached, id: "other", url: "https://example.com/session.zip" }],
    ]);
    const message = {
        id: mid, channelId: "123", content: "https://cdn.discordapp.com/attachments/123/444/linked.zip",
        attachments: files, author: { id: "1234", username: "Tester", displayAvatarURL: () => "" },
        createdTimestamp: 10000, messageSnapshots: new Collection(),
    } as unknown as Message;
    assert.deepEqual(previewableZips(message).map(upload => upload.id), [id]);
    const config = new ConfigManager("unused.json");
    const thread = {
        id: "starter", messages: { fetch: async ({ before }: { before?: string }) =>
            before ? new Collection() : new Collection([[mid, message]]) },
    } as unknown as TextThreadChannel;
    const submission = {
        getId: () => "starter", getConfigManager: () => config, getAttachments: () => getAllAttachments(thread, "another-bot"),
    } as unknown as Submission;
    await analyzeZip(file, zipFixture(sessionFiles()));
    assert.equal(recordZipPreview(submission, "starter", [file]), true);
    const picker = new SetAttachmentsMenu().getBuilder([attachment()], [], zipPreviews(submission)).toJSON();
    assert.equal(picker.options[0].label, "mystery.crea.zip");
    assert.match(picker.options[0].description!, /Crea 0\.0\.2/);
    const live = await new SetAttachmentsMenu().getBuilderOrNull(submission);
    assert.ok(live?.toJSON().options.some(option => option.label === file.name && option.description?.includes("2 timelines")));
    assert.equal(config.getConfig(SubmissionConfigs.ATTACHMENTS), null);
    const candidate = { id: `${mid}:${id}`, name: file.name, kind: "zip", state: "open", fromEditor: true } as Candidate;
    config.setConfig(SubmissionConfigs.CANDIDATES, [candidate]);
    const world = { ...attachment("world.zip", "other"), wdl: { version: "1.21" } };
    config.setConfig(SubmissionConfigs.ATTACHMENTS, [world]);
    assert.equal(recordZipPreview(submission, mid, [file]), true);
    const found = config.getConfig(SubmissionConfigs.CANDIDATES)[0];
    assert.equal(found.kind, "crea");
    assert.match(found.summary!, /saved results/);
    assert.equal(found.relation, "unknown");
    assert.deepEqual(replaceTargets(postFileKind(file), file.name, [world, file]), [file]);
    assert.deepEqual(replaceTargets("world", file.name, [world, file]), [world]);
    assert.deepEqual(replaceTargets("zip", file.name, [world, file]), []);
    config.setConfig(SubmissionConfigs.CANDIDATES, [{ ...candidate, state: "dismissed" }]);
    assert.equal(recordZipPreview(submission, mid, [file]), false);
    assert.equal(config.getConfig(SubmissionConfigs.CANDIDATES)[0].state, "dismissed");
});

test("a Crea suffix survives edits and duplicate numbering while LFS still sees zip", async () => {
    const session = zipFixture(sessionFiles());
    for (const input of ["test.zip", "test.CREA.ZIP", "test.crea.crea.zip"]) {
        assert.equal(await checkedUploadName(input, session), "test.crea.zip");
    }
    assert.equal(await checkedUploadName("world.zip", zipFixture({ "level.dat": worldLevel("1.21") })), "world.zip");
    assert.equal(await checkedUploadName("notes.zip", zipFixture({ "intro.md": "test" })), "notes.zip");
    assert.equal(sessionFileName("v.2.3.zip"), "v.2.3.crea.zip");
    assert.deepEqual(splitFileName("v.2.3.crea.zip"), { basename: "v.2.3", ext: "crea.zip" });
    assert.equal(getFileExtension("v.2.3.crea.zip"), "zip");
    assert.equal(getFileNameWithoutExtension("v.2.3.crea.zip"), "v.2.3");
    for (const name of ["Build", "Build.zip", "Build.crea.zip", "Build.crea"]) {
        assert.equal(editedFileName("old.crea.zip", name), "Build.crea.zip");
    }
    assert.equal(editedFileName("world.zip", "New"), "New.zip");
    const names = deduplicateAttachmentNames([attachment("case.crea.zip"), attachment("case.crea.zip")], "IS04_");
    assert.deepEqual(names.map(file => file.name), ["IS04_case.crea.zip", "IS04_case_1.crea.zip"]);
});

test("reanalyzing an archive keeps the attachment directory and a colliding existing file", async () => {
    const folder = await fs.mkdtemp(path.join(process.cwd(), "archive-test-"));
    try {
        const file = attachment("IS1_build.zip");
        file.path = "attachments/IS1_build.zip";
        const contents = zipFixture(sessionFiles());
        await fs.mkdir(path.join(folder, "attachments"));
        const existing = path.join(folder, "attachments", "IS1_build.crea.zip");
        await fs.writeFile(existing, "existing");
        await fs.writeFile(path.join(folder, file.path), contents);
        await analyzeAttachments([file], folder);
        assert.equal(file.name, "IS1_build_1.crea.zip");
        assert.equal(file.path, "attachments/IS1_build_1.crea.zip");
        assert.equal(await fs.readFile(existing, "utf8"), "existing");
        assert.deepEqual(await fs.readFile(path.join(folder, file.path)), contents);
        await analyzeAttachments([file], folder);
        assert.equal(file.name, "IS1_build_1.crea.zip");
    } finally {
        await fs.rm(folder, { recursive: true, force: true });
    }
});

test("two uploads renamed at once preserve both sessions under distinct compound filenames", async t => {
    const folder = await fs.mkdtemp(path.join(process.cwd(), "session-collision-"));
    t.after(() => fs.rm(folder, { recursive: true, force: true }));
    await fs.mkdir(path.join(folder, "attachments"));
    const files = [attachment("IS1_build.zip"), attachment("IS1_build.crea.crea.zip", "789")];
    const originals = files.map((_, index) => zipFixture(sessionFiles("", index)));
    for (const [i, file] of files.entries()) {
        file.path = "attachments/" + file.name;
        await fs.writeFile(path.join(folder, file.path), originals[i]);
    }
    await analyzeAttachments(files, folder);
    assert.deepEqual(files.map(file => file.name).sort(), ["IS1_build.crea.zip", "IS1_build_1.crea.zip"]);
    for (const [i, file] of files.entries()) assert.deepEqual(await fs.readFile(path.join(folder, file.path!)), originals[i]);
});

test("direct uploads are renamed before the bot copies them and use the new Discord id on disk", async () => {
    const bytes = zipFixture(sessionFiles());
    const server = createServer((_request, response) => response.end(bytes));
    const folder = await fs.mkdtemp(path.join(process.cwd(), "relay-test-"));
    try {
        await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
        const address = server.address();
        assert.ok(address && typeof address === "object");
        const file = attachment("copy.zip");
        file.url = `http://127.0.0.1:${address.port}/copy.zip`;
        file.size = bytes.length;
        await relayUpload(file, folder, async (name, source) => {
            assert.equal(name, "copy.crea.zip");
            assert.deepEqual(await fs.readFile(source), bytes);
            return { id: "4321", url: "https://example.org/copy.crea.zip" };
        });
        assert.equal(file.id, "4321");
        assert.equal(file.path, "4321-copy.crea.zip");
        assert.deepEqual(await fs.readdir(folder), [file.path]);
        assert.deepEqual(await fs.readFile(path.join(folder, file.path)), bytes);
        assert.equal(file.hash?.length, 64);
        await processAttachments([file], folder, {} as Bot);
        assert.equal(file.creaSessions?.length, 1);
        assert.equal(file.name, "copy.crea.zip");
    } finally {
        server.close();
        await fs.rm(folder, { recursive: true, force: true });
    }
});
