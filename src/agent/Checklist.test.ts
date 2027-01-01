import "../testing/nativeStubs.js";
import { test } from "node:test";
import assert from "node:assert/strict";
import { type Interaction } from "discord.js";
import { ConfigManager } from "../config/ConfigManager.js";
import { fakeGuild } from "../testing/FakeGuild.js";
import { SubmissionConfigs as C } from "../submissions/SubmissionConfigs.js";
import type { Submission } from "../submissions/Submission.js";
import { AuthorType } from "../submissions/Author.js";
import type { PendingChange } from "../submissions/SubmissionState.js";
import { openChecklist, pendingFor } from "./PendingStore.js";
const { applyPending } = await import("./ApplyPending.js");
const { starterZipInfo } = await import("../candidates/ZipPreview.js");
const { checklistFileLine } = await import("./Checklist.js");

function fixture() {
    const config = new ConfigManager("never-saved.json");
    const holder = fakeGuild(["submissionAgent", "fileCandidates"]);
    const submission = {
        getConfigManager: () => config,
        getGuildHolder: () => holder,
        getId: () => "thread",
        getAttachments: async () => [],
    } as unknown as Submission;
    const change: Extract<PendingChange, { kind: "checklist" }> = {
        id: "preview1",
        forUser: "poster",
        requestedBy: "agent",
        at: 100,
        summary: "AI filled the checklist",
        kind: "checklist",
        reasons: {},
        authors: [{ type: AuthorType.Unknown, username: "Sol" }],
        archiveChannelId: "one",
        tags: [{ id: "tag", name: "Tileable" }],
        imageIds: ["preview"],
        attachmentIds: ["file"],
    };
    config.setConfig(C.PENDING_CHANGES, [change]);
    return { config, change, submission };
}

test("an opening proposal covers only unanswered items and never moves tags to an unrelated channel", () => {
    const { submission, change, config } = fixture();
    assert.equal(pendingFor(submission, "poster", false)[0].summary, "Suggested checklist answers");
    assert.deepEqual(pendingFor(submission, "other", false), []);
    config.setConfig(C.AUTHORS, []);
    config.setConfig(C.ARCHIVE_CHANNEL_ID, "one");
    config.setConfig(C.IMAGES, []);
    const choices = openChecklist(submission, change)!;
    assert.equal(choices.authors, undefined);
    assert.equal(choices.imageIds, undefined);
    assert.equal(choices.archiveChannelId, undefined);
    assert.deepEqual(choices.tags, change.tags);
    config.setConfig(C.ARCHIVE_CHANNEL_ID, "two");
    assert.equal(openChecklist(submission, change)?.tags, undefined);
    config.setConfig(C.ATTACHMENTS, []);
    assert.deepEqual(pendingFor(submission, "poster", true), []);
    assert.equal(change.authors?.length, 1, "no in-place edits to stored proposals");
});

test("even an already-open confirmation cannot overwrite a manual checklist or block the review queue", async () => {
    const { submission, change, config } = fixture();
    const actor = {
        user: { id: "poster" },
        member: {},
        inGuild: () => true,
        inCachedGuild: () => true,
        memberPermissions: { has: () => true },
    } as unknown as Interaction;
    config.setConfig(C.AUTHORS, []);
    config.setConfig(C.ARCHIVE_CHANNEL_ID, "two");
    config.setConfig(C.TAGS, []);
    config.setConfig(C.IMAGES, []);
    config.setConfig(C.ATTACHMENTS, []);
    assert.equal((await applyPending(actor, submission, change)).ok, false);
    assert.equal(config.getConfig(C.ARCHIVE_CHANNEL_ID), "two");
    assert.deepEqual(config.getConfig(C.AUTHORS), []);
    assert.deepEqual(pendingFor(submission, "poster", true), []);
});

test("the checklist model receives the detected Crea filename and metadata only for the matching upload", async () => {
    const { submission, config } = fixture();
    config.setConfig(C.STARTER_ZIPS, {
        file: { name: "timeline.crea.zip", summary: "Crea · Light · 1 timeline · through tick 3" },
    });
    const metadata = await starterZipInfo(submission);
    const source = { id: "file", name: "timeline.zip", description: "", image: false, contentType: "application/zip" };
    const line = JSON.parse(checklistFileLine(source, metadata));
    assert.equal(line.name, "timeline.zip");
    assert.equal(line.detectedName, "timeline.crea.zip");
    assert.match(line.summary, /Light.*1 timeline.*tick 3/);
    assert.equal(JSON.parse(checklistFileLine({ ...source, id: "different" }, metadata)).summary, undefined);
});

test("a missing suggested upload leaves the choice open instead of confirming an empty list", async () => {
    const { submission, change, config } = fixture();
    const actor = { user: { id: "poster" }, member: {}, inGuild: () => true,
        inCachedGuild: () => true, memberPermissions: { has: () => true } } as unknown as Interaction;
    config.setConfig(C.AUTHORS, []);
    config.setConfig(C.ARCHIVE_CHANNEL_ID, "two");
    config.setConfig(C.TAGS, []);
    Object.assign(submission, {
        clearAttachmentsCache: () => {}, statusUpdated: async () => {}, save: async () => {}, checkReview: async () => {},
    });
    const result = await applyPending(actor, submission, change);
    assert.equal(result.ok, false);
    assert.match(result.message, /no longer available/);
    assert.equal(config.getConfig(C.ATTACHMENTS), null);
    assert.equal(config.getConfig(C.IMAGES), null);
    assert.equal(pendingFor(submission, "poster", false).length, 1);
    Object.assign(submission, { getAttachments: async () => { throw new Error("offline"); } });
    const offline = await applyPending(actor, submission, change);
    assert.equal(offline.ok, false);
    assert.match(offline.message, /Could not read the uploads/);
    assert.equal(config.getConfig(C.ATTACHMENTS), null);
    assert.equal(config.getConfig(C.IMAGES), null);
});
