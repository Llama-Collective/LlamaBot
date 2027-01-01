import "../testing/nativeStubs.js";
import assert from "node:assert/strict";
import test from "node:test";
import { type ButtonInteraction, type ModalSubmitInteraction, type ModalBuilder } from "discord.js";
import { fakeGuild } from "../testing/FakeGuild.js";
import { modalFields } from "../testing/ModalFields.js";
import { checkModal } from "../ui/DiscordLimits.js";
import type { Revision } from "../submissions/Revision.js";
import type { ArchiveEntryData } from "../archive/ArchiveEntry.js";
import { manualRange, sameVersionText } from "./VersionRange.js";
import { WorkQueue } from "../utils/WorkQueue.js";
const { DraftVersionButton, DraftVersionModal, VersionFilterModal, editVersionRecords, versionTarget } = await import("./VersionEditor.js");
const { ReviewCommand } = await import("../commands/ReviewCommand.js");

test("the version filter only accepts complete, ordered Java version inputs", () => {
    assert.deepEqual(manualRange("range", "1.21.4", "1.21.10"), { min: "1.21.4", max: "1.21.10", source: "manual" });
    for (const mode of ["min", "max", "exact", "tested"]) {
        assert.deepEqual(manualRange(mode, "26.4.1", ""), { [mode]: "26.4.1", source: "manual" });
        assert.equal(manualRange(mode, "26.4.1", "26.4.2"), null);
    }
    for (const text of ["", "test 1.21", "1.21.x", "1.21+", "26.4.1a", "1.21.1.1"]) assert.equal(manualRange("exact", text, ""), null);
    assert.equal(manualRange("range", "26.4.1", "1.21.10"), null);
    assert.equal(manualRange("other", "1.21", ""), null);
    assert.equal(sameVersionText({ versions: "1.21+", notes: "old" }, { versions: "1.21+", notes: "new" }), true);
    assert.equal(sameVersionText({ compatibility: "1.21+" }, { compatibility: "1.21.1+" }), false);
});

function fixture() {
    const holder = fakeGuild(["archiveHealth", "reviewBoard"]);
    const draft = { id: "token", records: { description: "Redstone", compatibility: "1.21+", notes: "Keep this" },
        styles: { compatibility: { headerText: "Supported versions" } } } as unknown as Revision;
    const post = { id: "1500000000000000000", code: "IS013", updatedAt: 10, post: { threadId: "published" },
        versionRange: { source: "compatibility", min: "1.21" }, records: structuredClone(draft.records) } as unknown as ArchiveEntryData;
    const lock = new WorkQueue(), commits: string[] = [], replies: string[] = [], forms: ModalBuilder[] = [];
    const config = holder.getConfigManager();
    const sub = { getConfigManager: () => config, getRevisionsManager: () => ({ getDraft: async () => draft }) };
    const entry = { getData: () => post, getDataPath: () => "data.json", savePrivate: async () => {} };
    const repo = {
        withRepoLock: lock.run.bind(lock), findEntryBySubmissionId: async (id: string) => id === post.id ? { entry } : null,
        commitAndPush: async (message: string) => { commits.push(message); },
    };
    Object.assign(holder, {
        getSchema: () => ({ properties: { description: {}, compatibility: { type: "string" } } }),
        getSubmissionsManager: () => ({ getSubmission: async () => sub }), getRepositoryManager: () => repo,
    });
    const press = (actor: string) => ({
        user: { id: actor }, member: { user: { id: actor }, roles: { cache: new Map() } },
        channelId: post.id, channel: { isThread: () => true, ownerId: "author" },
        inGuild: () => true, inCachedGuild: () => true, memberPermissions: { has: () => actor === "editor" },
        reply: async ({ content }: { content: string }) => replies.push(content),
        editReply: async ({ content }: { content: string }) => replies.push(content),
        showModal: async (form: ModalBuilder) => { checkModal(form); forms.push(form); }, deferReply: async () => {},
    });
    return { holder, post, draft, press, forms, commits, replies };
}

test("the draft version button respects authorship and preserves the archive schema, formatting and unrelated fields", async () => {
    const f = fixture();
    for (const role of ["visitor", "editor", "author"]) await new DraftVersionButton().execute(f.holder, f.press(role) as unknown as ButtonInteraction);
    assert.equal(f.forms.length, 2);
    assert.match(f.replies[0], /Only the authors and editors/);
    assert.match(JSON.stringify(f.forms[0]), /compatibility.*1.21\+/);
    const change = editVersionRecords(f.holder, f.draft, () => "Tested in 26.4.1. Keep lower speeds on older versions.");
    assert.deepEqual(change.styles, f.draft.styles);
    assert.deepEqual(change.records, { ...f.draft.records, compatibility: "Tested in 26.4.1. Keep lower speeds on older versions." });
    assert.equal(f.draft.records.compatibility, "1.21+");
    assert.throws(() => editVersionRecords(f.holder, f.draft, () => "1.21+\n## Notes\nRewrite this"));
    const added = editVersionRecords(f.holder, { ...f.draft, records: { description: "Keep" } }, () => "1.21+");
    assert.deepEqual(added.records, { description: "Keep", compatibility: "1.21+" });
    const list = editVersionRecords(f.holder, { ...f.draft, records: { versions: ["1.21"] } }, () => "1.21.4+");
    assert.deepEqual(list.records.versions, ["1.21.4+"]);
    await new DraftVersionModal().execute(f.holder, f.press("author") as unknown as ModalSubmitInteraction, "older");
    assert.match(f.replies.at(-1)!, /changed/i);
    const command = new ReviewCommand().getBuilder(f.holder).toJSON();
    assert.ok(command.options?.some(option => option.name === "version"));
});

test("published filters are editor-only, guard against stale saves and can go back to automatic indexing", async () => {
    const f = fixture(), modal = new VersionFilterModal();
    const original = structuredClone(f.post);
    const target = versionTarget(f.post);
    const form = modal.getBuilder(f.post);
    checkModal(form);
    assert.match(JSON.stringify(form), /Use post text/);
    const submit = (actor: string, mode: string, base = target) => modal.execute(f.holder, {
        ...f.press(actor), fields: modalFields({ mode: [mode], version: "26.4.1", through: "" }),
    } as unknown as ModalSubmitInteraction, base);
    await submit("author", "exact");
    assert.equal(f.commits.length, 0);
    await Promise.all([submit("editor", "tested"), submit("editor", "max")]);
    assert.deepEqual(f.post.versionRange, { tested: "26.4.1", source: "manual" });
    assert.equal(f.commits.length, 1);
    assert.ok(f.replies.some(reply => reply.includes("changed")));
    assert.deepEqual({ ...f.post, versionRange: original.versionRange }, original);
    await submit("editor", "auto", versionTarget(f.post));
    assert.deepEqual(f.post, original);
    assert.equal(f.commits.length, 2);
});
