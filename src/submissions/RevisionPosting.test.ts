import "../testing/nativeStubs.js";
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { previewChecks, submissionPreview } from "../crea/PreviewImage.js";
import type { Image } from "./Image.js";
import fs from "node:fs/promises";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { MessageFlags, type ButtonInteraction, type ModalSubmitInteraction, type AnySelectMenuInteraction } from "discord.js";
import type { Menu } from "../interface/Menu.js";
import { fakeGuild } from "../testing/FakeGuild.js";
import { scriptedAgent } from "../testing/AgentScript.js";
import { GuildConfigs } from "../config/GuildConfigs.js";
import type { RevisionMeta } from "./RevisionPosting.js";
import { SubmissionStatus } from "./SubmissionStatus.js";
import { RevisionType } from "./Revision.js";
import type { Submission as SubmissionType } from "./Submission.js";

const { Submission } = await import("./Submission.js");
const { SubmissionConfigs } = await import("./SubmissionConfigs.js");
const { DraftChanged } = await import("./RevisionManager.js");
const { describeChange, saveDraft, refreshDraft, refreshDraftThumbnail } = await import("./RevisionPosting.js");
const { applyEdit } = await import("../agent/ApplyPending.js");
const { getButtons } = await import("../components/buttons/index.js");
const { getMenus } = await import("../components/menus/index.js");
const { splitCustomId } = await import("../components/CustomIds.js");
const { EditRevisionModal } = await import("../components/modals/EditRevisionModal.js");
const { PanelSinceButton } = await import("../components/buttons/PanelSinceButton.js");
const { renderPanelSections } = await import("./PanelSections.js");
const { recordLook } = await import("./sections/LastLooked.js");
await import("./sections/PanelActionsSection.js");

const threadId = "150000000000000001";
const editor = "150000000000000002";
const bot = "150000000000000003";
type Payload = { embeds: unknown[]; components: unknown[]; content?: string };
type Posted = Payload & {
    id: string; guildId: string; channelId: string; author: { id: string };
    edit(options: Payload): Promise<Posted>; delete(): Promise<void>;
};

async function fixture(t: TestContext, panel = false) {
    const folder = await fs.mkdtemp(path.join(process.cwd(), "draft-test-"));
    t.after(() => fs.rm(folder, { recursive: true, force: true }));
    const files = path.join(folder, "revisions");
    const config = path.join(folder, "submission.json");
    const holder = fakeGuild(panel ? ["panel", "quietBot"] : []);
    const messages = new Map<string, Posted>();
    const controls = { failEdit: "", failFetch: "", failSend: false, sent: 0 };
    const channel = {
        client: { user: { id: bot } }, name: "Sorter", id: threadId, ownerId: editor,
        isSendable: () => true, isThread: () => true, archived: false,
        messages: { fetch: async (query: string | {message: string}) => {
            const id = typeof query === "string" ? query : query.message;
            if (id === controls.failFetch) throw new Error("Offline");
            const message = messages.get(id);
            if (!message) throw Object.assign(new Error("Unknown Message"), { code: 10008 });
            return message;
        } },
        send: async (options: Payload) => {
            if (controls.failSend) throw new Error("Send failed");
            const id = String(160000000000000000n + BigInt(++controls.sent));
            const posted: Posted = {
                id, guildId: holder.getGuildId(), channelId: threadId, author: { id: bot }, ...options,
                edit: async next => {
                    if (controls.failEdit === id) throw new Error("Edit failed");
                    return Object.assign(posted, next);
                },
                delete: async () => { messages.delete(id); },
            };
            messages.set(id, posted);
            return posted;
        },
    };
    const submission = new Submission(holder, threadId, folder);
    Object.assign(holder, {
        getGuildFolder: () => folder, getBot: () => ({ client: channel.client }),
        getGuild: () => ({ channels: { fetch: async () => channel } }),
        getSchemaStyles: () => ({}), getSubmissionsManager: () => ({ getSubmission: async () => submission }),
    });
    const reload = async () => {
        const loaded = new Submission(holder, threadId, folder);
        await loaded.load();
        return loaded;
    };
    const visible = () => JSON.stringify([...messages.values()].map(({ embeds, components }) => [embeds, components]));
    const readConfig = async () => JSON.parse(await fs.readFile(config, "utf8"));
    return { submission, manager: submission.getRevisionsManager(), holder, config, files, channel, messages, controls, visible, readConfig, reload };
}

function edit(submission: SubmissionType, parentRevision: string | null, text: string) {
    return saveDraft(submission, {
        type: RevisionType.Manual, parentRevision, timestamp: Date.now(), records: { description: text }, styles: {}, references: [],
    }, { by: editor, source: "manual" });
}

for (const panel of [false, true]) {
    test(`edits and restarts keep one draft, one compatible path and no numbered notices (panel ${panel})`, async t => {
        const f = await fixture(t, panel);
        const first = await edit(f.submission, null, "Original copy");
        const stable = (await f.readConfig()).revisions[0].id;
        let draft = first;
        for (let i = 1; i <= 12; i++) {
            const previous = draft.id;
            draft = await edit(f.submission, previous, `Updated ${i}`);
            assert.notEqual(draft.id, previous);
            assert.notEqual(draft.id, stable);
            assert.deepEqual(draft.messageIds, first.messageIds);
            assert.equal(await f.manager.getRevisionById(previous), null);
        }
        const data = await f.readConfig();
        assert.deepEqual(data.revisions, [{ id: stable, editId: draft.id, isCurrent: true }]);
        assert.equal(data.revision_line, undefined);
        assert.deepEqual(await fs.readdir(f.files), [`${stable}.json`]);
        // The same path selection as Crea's direct reader.
        const selected = data.revisions.find((r: { isCurrent: boolean }) => r.isCurrent);
        const body = JSON.parse(await fs.readFile(path.join(f.files, `${selected.id}.json`), "utf8"));
        assert.equal(body.id, stable);
        assert.equal(body.editId, draft.id);
        assert.equal(body.parentRevision, null);
        assert.deepEqual(body.records, { description: "Updated 12" });
        assert.doesNotMatch(JSON.stringify(data) + JSON.stringify(body), /Original copy|Updated 11/);
        assert.equal(f.controls.sent, 1);
        assert.match(f.visible(), /Updated 12/);
        assert.match(f.visible(), /edit-submission-button/);
        assert.doesNotMatch(f.visible(), /make-revision-current|Archived|p-history|p-restore/);
        const loaded = await f.reload();
        assert.deepEqual(await loaded.getRevisionsManager().getDraft(), draft);
        await edit(loaded, draft.id, "After restart");
        assert.equal(f.controls.sent, 1);
        assert.deepEqual(await fs.readdir(f.files), [`${stable}.json`]);
        assert.match(f.visible(), /After restart/);
    });
}

const preview = (id: string, name = "preview.png") => ({
    id, name, path: "processed/" + id + ".png", url: `https://cdn.discordapp.com/attachments/${threadId}/${id}/${name}?ex=dead&hm=old`,
} as Image);

test("first draft page and View post use the same checked preview as the board without exposing it on disk", async t => {
    const f = await fixture(t, true);
    const { privateKey } = generateKeyPairSync("ed25519");
    Object.assign(f.holder, { getBot: () => ({ client: f.channel.client, getCreaGrantKey: () => privateKey }) });
    const cfg = f.submission.getConfigManager();
    const hidden = { ...preview("150000000000001112", "SPOILER_hidden.png"), name: "renamed.png" };
    const selected = preview("150000000000001113");
    cfg.setConfig(SubmissionConfigs.IMAGES, [hidden, selected]);
    const url = submissionPreview(f.submission)!;
    assert.ok(url.includes(selected.id) && !url.includes(hidden.id));
    const check = t.mock.method(previewChecks, "image", async (input?:string) => input);
    const draft = await edit(f.submission, null, "Long description. ".repeat(540));
    assert.ok(draft.messageIds.length > 1);
    assert.deepEqual(check.mock.calls[0].arguments, [url]);
    assert.ok(JSON.stringify(f.messages.get(draft.messageIds[0])!.embeds).includes(url));
    for (const id of draft.messageIds.slice(1)) assert.doesNotMatch(JSON.stringify(f.messages.get(id)!.embeds), /thumbnail/);
    const { RevisionEmbed } = await import("../embed/RevisionEmbed.js");
    const view = await RevisionEmbed.render(f.submission, draft);
    assert.equal(view.embeds[0].data.thumbnail?.url, url);
    assert.ok(view.embeds.slice(1).every(part => !part.data.thumbnail));
    assert.ok(!JSON.stringify(await f.readConfig()).includes(url));
    assert.ok(!JSON.stringify(await f.manager.getDraft()).includes(url));
});

test("a saved image swap, outage, recovery and removal update only the thumbnail of the original message", async t => {
    const f = await fixture(t, true);
    const cfg = f.submission.getConfigManager();
    const draft = await edit(f.submission, null, "The lamp lights.");
    const id = draft.messageIds[0];
    const original = f.messages.get(id)!;
    const editSpy = t.mock.method(original, "edit");
    const picture = preview("150000000000001114");
    cfg.setConfig(SubmissionConfigs.IMAGES, [picture]);
    await refreshDraftThumbnail(f.submission);
    assert.match(f.visible(), /preview\.png/);
    assert.doesNotMatch(f.visible(), /ex=dead|hm=old/);
    await refreshDraftThumbnail(f.submission);
    assert.equal(editSpy.mock.callCount(), 1);
    const next = preview("150000000000001115", "new.png");
    cfg.setConfig(SubmissionConfigs.IMAGES, [next]);
    const probe = t.mock.method(previewChecks, "image", async () => undefined);
    await refreshDraftThumbnail(f.submission);
    assert.doesNotMatch(f.visible(), /thumbnail/);
    probe.mock.restore();
    await refreshDraftThumbnail(f.submission);
    assert.match(f.visible(), /new\.png/);
    cfg.setConfig(SubmissionConfigs.IMAGES, []);
    await refreshDraftThumbnail(f.submission);
    assert.doesNotMatch(f.visible(), /thumbnail/);
    assert.match(f.visible(), /The lamp lights/);
    assert.match(f.visible(), /edit-submission-button/);
    assert.equal(editSpy.mock.callCount(), 4);
    assert.equal(f.controls.sent, 1);
    assert.deepEqual(await f.manager.getDraft(), draft);
    assert.equal(cfg.getConfig(SubmissionConfigs.REVIEW_CHANGE), null);
});

test("existing drafts gain the selected thumbnail on a visit, without reopening, reposting or touching another message", async t => {
    const f = await fixture(t, true);
    const draft = await edit(f.submission, null, "The lamp lights.");
    const id = draft.messageIds[0];
    const original = f.messages.get(id)!;
    const editSpy = t.mock.method(original, "edit");
    f.submission.getConfigManager().setConfig(SubmissionConfigs.IMAGES, [preview("150000000000001116")]);
    await f.submission.save();
    const loaded = await f.reload();
    f.channel.archived = true;
    await refreshDraftThumbnail(loaded);
    f.channel.archived = false;
    original.author.id = editor;
    await refreshDraftThumbnail(loaded);
    original.author.id = bot;
    f.messages.delete(id);
    await refreshDraftThumbnail(loaded);
    assert.equal(f.controls.sent, 1);
    assert.equal(editSpy.mock.callCount(), 0);
    f.messages.set(id, original);
    await refreshDraftThumbnail(loaded);
    await refreshDraftThumbnail(loaded);
    assert.equal(editSpy.mock.callCount(), 1);
    assert.match(f.visible(), /preview\.png/);
    assert.deepEqual(await loaded.getRevisionsManager().getDraft(), draft);
});

test("old submissions honor the selected copy, handle missing selections and preserve original files on first edit", async t => {
    const f = await fixture(t);
    await fs.mkdir(f.files);
    const a = await f.channel.send({ embeds: [], components: [] });
    const b = await f.channel.send({ embeds: [], components: [] });
    const saved = [a, b].map(({ id }, i) => JSON.stringify({
        id, records: { description: i ? "Newer" : "Selected" }, styles: {}, timestamp: i + 1, parentRevision: null, messageIds: [id],
    }));
    const file = (id: string) => path.join(f.files, `${id}.json`);
    await fs.writeFile(file(a.id), saved[0]);
    await fs.writeFile(file(b.id), saved[1]);
    const legacy = { revisions: [{ id: a.id, isCurrent: false }, { id: b.id, isCurrent: false }], anotherKey: 12 };
    await fs.writeFile(f.config, JSON.stringify(legacy, null, 2));
    const fallback = await f.reload();
    assert.equal((await fallback.getRevisionsManager().getDraft())?.records.description, "Newer");
    legacy.revisions[0].isCurrent = true;
    await fs.writeFile(f.config, JSON.stringify(legacy, null, 2));
    await f.submission.load();
    assert.equal(f.submission.getConfigManager().needsSave(), false);
    assert.equal((await f.manager.getDraft())?.records.description, "Selected");
    assert.deepEqual((await f.manager.getDraft())?.references, []);
    assert.equal(await f.manager.getRevisionById(b.id), null);
    await assert.rejects(edit(f.submission, b.id, "Wrong one"), DraftChanged);
    const edited = await edit(f.submission, a.id, "Live");
    assert.deepEqual(edited.messageIds, [a.id]);
    await edit(f.submission, edited.id, "Second change");
    assert.equal((await f.readConfig()).revisions.length, 1);
    assert.equal((await f.readConfig()).anotherKey, 12);
    assert.equal((await fs.readdir(f.files)).length, 3);
    assert.equal(await fs.readFile(file(a.id), "utf8"), saved[0]);
    assert.equal(await fs.readFile(file(b.id), "utf8"), saved[1]);
    assert.deepEqual(b.embeds, []);
    assert.equal((await (await f.reload()).getRevisionsManager().getDraft())?.records.description, "Second change");
});

test("simultaneous saves serialize, stale editing and AI proposals cannot replace the winner", async t => {
    const f = await fixture(t);
    const first = await edit(f.submission, null, "Base");
    const [a, b] = await Promise.allSettled([edit(f.submission, first.id, "Winner"), edit(f.submission, first.id, "Lost")]);
    assert.equal(a.status, "fulfilled");
    assert.ok(b.status === "rejected" && b.reason instanceof DraftChanged);
    assert.equal((await f.manager.getDraft())?.records.description, "Winner");
    const ai = await applyEdit(f.submission, editor, first.id, { description: "Old AI proposal" }, {}, "ai-edit", "stale");
    assert.equal(ai.ok, false);
    assert.match(ai.message, /changed/);
    const replies: { content: string; files: { attachment: Buffer }[]; flags: MessageFlags }[] = [];
    const interaction = {
        channelId: threadId, inCachedGuild: () => true, member: {}, inGuild: () => true,
        user: { id: editor }, memberPermissions: { has: () => true },
        fields: { getTextInputValue: (name: string) => name === "input1" ? "Unsaved" : "remainder" },
        reply: async (event: typeof replies[number]) => replies.push(event),
    } as unknown as ModalSubmitInteraction;
    await new EditRevisionModal().execute(f.holder, interaction, first.id);
    assert.equal(replies[0].flags, MessageFlags.Ephemeral);
    assert.match(replies[0].content, /draft changed/);
    assert.equal(replies[0].files[0].attachment.toString(), "Unsaved\nremainder");
    assert.doesNotMatch(f.visible(), /Lost|Unsaved|proposal/);
    assert.match(f.visible(), /Winner/);
    assert.equal(f.controls.sent, 1);
});

test("applying an approved short rewrite changes just the exact quote once in the original message", async t => {
    const { applyEditPlan } = await import("../staff/ApplyEditPlan.js");
    const { wordingChange } = await import("../staff/Wording.js");
    const f = await fixture(t,true);
    Object.assign(f.holder,{ getSchema:()=>({properties:{description:{type:"string"}}}) });
    const cfg = f.submission.getConfigManager();
    const before = "Two stone blocks support the lever and lamp.";
    const after = "Stone supports the lever and lamp.";
    const draft = await edit(f.submission,null,"One. " + before + " End.");
    cfg.setConfig(SubmissionConfigs.STATUS,SubmissionStatus.NEED_ENDORSEMENT);
    Object.assign(f.submission,{ statusUpdated:async()=>{} });
    const target = { submission:f.submission, channel:f.channel, manage:true } as unknown as import("../staff/Target.js").Target;
    const wording = { before, after };
    const text = await wordingChange(f.submission, wording);
    await applyEditPlan(target, {id:editor} as never, { action: "suggest", wording }, { text }, async () => target);
    const current = await f.manager.getDraft();
    assert.deepEqual(current?.records,{description:"One. " + after + " End."});
    assert.deepEqual(current?.messageIds,draft.messageIds);
    assert.equal(current?.by,editor);
    assert.equal(current?.source,"ai-edit");
    assert.equal(f.controls.sent,2);
    assert.doesNotMatch(f.visible(),/Two stone blocks/);
    await assert.rejects(wordingChange(f.submission,{before,after}),/match/);
    await assert.rejects(wordingChange(f.submission,{before:".",after:"!"}),/match/);
    const literal=await wordingChange(f.submission,{before:"Stone",after:"$&"});
    assert.match(literal.records.description as string,/One\. \$& supports/);
});

for (const mode of ["success", "bad image", "source changed", "disk full", "access lost"]) {
    test("one reviewed edit saves text, a credit, an upload and an image together · " + mode, async t => {
        const { createServer } = await import("node:http");
        const { default: sharp } = await import("sharp");
        const { draftUpdate } = await import("../staff/DraftUpdate.js");
        const { applyEditPlan } = await import("../staff/ApplyEditPlan.js");
        const { AuthorType } = await import("./Author.js");
        const { AttachmentSource } = await import("./Attachment.js");
        const { MessageType, Collection } = await import("discord.js");
        const f = await fixture(t, true);
        const cfg = f.submission.getConfigManager();
        const user = { type: AuthorType.Unknown, username: "Original designer" } as const;
        const saved = (id: string, name: string) => ({
            id, name, description: "", author: user, contentType: "application/octet-stream", canDownload:true, timestamp:10,
            source: AttachmentSource.MessageAttachment, url:"https://cdn.discordapp.com/attachments/" + threadId + "/" + id + "/" + name,
        });
        const old = {...saved("150000000000000051","old.txt"),path:"old.txt"};
        const image = {...saved("150000000000000052","old.png"),path:"old.png"};
        const fileDir = f.submission.getAttachmentFolder(), imageDir = f.submission.getProcessedImagesFolder();
        await fs.mkdir(fileDir); await fs.mkdir(imageDir);
        await fs.writeFile(path.join(fileDir,old.path),"previous");
        await fs.writeFile(path.join(imageDir,image.path),"previous");
        cfg.setConfig(SubmissionConfigs.AUTHORS,[user]);
        cfg.setConfig(SubmissionConfigs.ATTACHMENTS,[old]);
        cfg.setConfig(SubmissionConfigs.IMAGES,[image]);
        cfg.setConfig(SubmissionConfigs.IS_LOCKED,true);
        const original = await edit(f.submission,null,"Original draft");
        cfg.setConfig(SubmissionConfigs.STATUS,SubmissionStatus.ACCEPTED);
        await f.submission.save(true);

        const input = saved("150000000000000061", "next.txt");
        const cover = {...saved("150000000000000062", "next.png"), contentType:"image/png"};
        const upload = {
            id:"150000000000000060", channelId:threadId, guildId:f.holder.getGuildId(), type:MessageType.Default,
            author:{id:editor, bot:false, username:"Ada",displayAvatarURL:()=>"https://example.invalid"},
            createdTimestamp:20, content:"Changes to the output.", messageSnapshots:new Collection(),
            attachments:new Collection([[input.id,input],[cover.id,cover]]),
        };
        f.messages.set(upload.id, upload as unknown as Posted);
        const png = await sharp({create: {width: 5, height: 7, channels: 3, background: "blue"}}).png().toBuffer();
        let sawUnchanged = false;
        const server = createServer((request, response) => {
            if (request.url === "/image" && mode === "source changed") upload.attachments.delete(input.id);
            if (request.url === "/image") {
                sawUnchanged = cfg.getConfig(SubmissionConfigs.ATTACHMENTS)?.[0].id === old.id &&
                    cfg.getConfig(SubmissionConfigs.IMAGES)?.[0].id === image.id &&
                    f.manager.getCurrentRevision()?.id === original.id;
            }
            response.end(request.url === "/image" && mode !== "bad image" ? png : "updated");
        });
        await new Promise<void>(resolve => server.listen(0,"127.0.0.1",resolve));
        t.after(()=>{ server.close(); });
        const address = server.address();
        assert.ok(address && typeof address === "object");
        const post = async (_route:string, request: {body:{attachment_urls:string[]}}) => ({
            refreshed_urls: request.body.attachment_urls.map(url=>({original:url,refreshed:
                "http://127.0.0.1:" + address.port + (url === cover.url ? "/image" : "/file")})),
        });
        Object.assign(f.channel.client,{rest:{post}});
        Object.assign(f.submission,{statusUpdated:async()=>{},checkReview:async()=>{}});
        const target = {submission:f.submission,channel:f.channel,manage:true} as unknown as import("../staff/Target.js").Target;
        const body = "Update the post https://discord.com/channels/" + upload.guildId + "/" + threadId + "/" + upload.id;
        const task = {action:"suggest" as const,draftUpdate: await draftUpdate({
            input:{holder:f.holder,body,cutoff:"150000000000000099"}, messages:new Set(),
        } as never, target)};
        const next = {
            text:{base:original.id,records:{description:"Updated draft"},styles:{}},
            authors:[user,{type:AuthorType.Unknown, username:"New designer"} as const],
            attachments:[input],images:[cover],
        };
        if (mode === "disk full") t.mock.method(cfg,"saveConfigOrThrow",async()=>{throw new Error("disk full");});
        const apply = () => applyEditPlan(target,{id:editor} as never,task,next,async()=>{
            if (mode === "access lost") throw new Error("access lost");
            return target;
        });
        if (mode === "success") assert.match(await apply(),/Applied changes/);
        else await assert.rejects(apply, /disk full|image|source update changed|access lost/);
        assert.ok(sawUnchanged);
        const loaded = await f.reload();
        const record = loaded.getConfigManager();
        const live = await loaded.getRevisionsManager().getDraft();
        const success = mode === "success";
        assert.equal(record.getConfig(SubmissionConfigs.AUTHORS)?.length,success ? 2 : 1);
        assert.equal(live?.records.description, success ? "Updated draft" : "Original draft");
        assert.equal(live?.id === original.id, !success);
        assert.equal(record.getConfig(SubmissionConfigs.IS_LOCKED),true);
        assert.deepEqual(live?.messageIds, original.messageIds);
        assert.match(f.visible(),success?/Updated draft/:/Original draft/);
        assert.equal(f.visible().includes("New designer"),success);
        for (const [dir,key,wanted] of [[fileDir,SubmissionConfigs.ATTACHMENTS,success ? input : old],
            [imageDir,SubmissionConfigs.IMAGES,success ? cover : image]] as const) {
            const [selected] = record.getConfig(key) ?? [];
            assert.equal(selected.id,wanted.id);
            assert.deepEqual(await fs.readdir(dir),[selected.path]);
            assert.equal(cfg.getConfig(key)?.[0].id,wanted.id);
            assert.equal(!!selected.hash, success);
        }
        assert.deepEqual(await fs.readdir(f.submission.getTempFolder()),[]);
        assert.equal(f.submission.imagesProcessing || f.submission.attachmentsProcessing, false);
        assert.equal(f.controls.sent, success ? 2 : 1);
        if (success) {
            const change = record.getConfig(SubmissionConfigs.REVIEW_CHANGE)!;
            const notice = f.messages.get(change.messageId!)!.content!;
            assert.match(notice, /description/);
            assert.match(notice, /[Cc]redited .*New designer/);
            assert.match(notice, /old\.txt.*next\.txt/);
            assert.match(notice, /cover.*old\.png.*next\.png/);
            assert.ok(notice.includes(upload.id));
            assert.match(change.summary, /description.*New designer.*next\.txt.*next\.png/);
            assert.equal(live?.summary, change.summary);
            assert.doesNotMatch(notice + JSON.stringify(change), /Original draft|Updated draft|cdn.discordapp|Update the post/);
            assert.doesNotMatch(JSON.stringify(change), /https?:/);
        } else assert.equal(record.getConfig(SubmissionConfigs.REVIEW_CHANGE), null);
    });
}

test("pending edits show actual changed passages, with one decision after the final part and no stale Apply button", async t => {
    const { pendingPage } = await import("../agent/PendingView.js");
    const { page } = await import("../ui/Design.js");
    const { outbound } = await import("../ui/Outbound.js");
    const f = await fixture(t, true);
    const current = await edit(f.submission, null, "Original sentence.");
    const cfg = f.submission.getConfigManager();
    const proposed = {
        forUser: editor, requestedBy: editor, at: 1, summary: "Shorter version", id: "text", kind: "edit" as const,
        baseRevisionId: current.id, records: { description: "Short version." }, styles: {}, source: "ai-edit" as const,
    };
    cfg.setConfig(SubmissionConfigs.PENDING_CHANGES, [proposed]);
    const one = JSON.stringify(await pendingPage(f.submission,editor,false));
    assert.match(one, /- Original sentence/);
    assert.match(one, /\+ Short version/);
    assert.match(one, /Apply edit/);
    proposed.records.description = "Another line.\n".repeat(280);
    const first = await pendingPage(f.submission,editor,false);
    assert.doesNotMatch(JSON.stringify(first), /Apply edit/);
    const last = await pendingPage(f.submission,editor,false,undefined,999);
    assert.match(JSON.stringify(last), /Apply edit/);
    for (const view of [first, last]) await outbound(await page(view), "exact");
    proposed.baseRevisionId = "obsolete";
    const stale = JSON.stringify(await pendingPage(f.submission,editor,false));
    assert.doesNotMatch(stale, /Apply edit/);
    assert.match(stale, /Discard/);
    assert.equal(f.controls.sent,1);
});

test("a saved draft drops obsolete text proposals and preserves unrelated checklist work", async t => {
    const f = await fixture(t);
    const first = await edit(f.submission, null, "Base");
    const head = { forUser: editor, requestedBy: editor, at: 1, summary: "Suggestion" };
    f.submission.getConfigManager().setConfig(SubmissionConfigs.PENDING_CHANGES, [
        { ...head, id: "text", kind: "edit", baseRevisionId: first.id, records: { notes: "Stale proposal" }, styles: {}, source: "ai-edit" },
        { ...head, id: "other", kind: "checklist", reasons: {} },
    ]);
    await edit(f.submission, first.id, "Updated");
    assert.doesNotMatch(await fs.readFile(f.config, "utf8"), /Stale proposal/);
    const pending = (await f.reload()).getConfigManager().getConfig(SubmissionConfigs.PENDING_CHANGES);
    assert.deepEqual(pending.map(row => row.id), ["other"]);
});

test("publication and saves cannot interleave, even if an interaction outwaits the normal queue", async t => {
    const f = await fixture(t);
    const first = await edit(f.submission, null, "Base");
    const write = edit(f.submission, first.id, "Edited");
    await assert.rejects(f.submission.publish(), /edit to finish/);
    const current = await write;
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    Object.assign(f.holder, { getRepositoryManager: () => ({
        addOrUpdateEntryFromSubmission: async () => { await held; throw new Error("End of simulated publish"); },
    }) });
    const publish = f.submission.publish();
    assert.equal(f.submission.canDiscard(), false);
    await assert.rejects(edit(f.submission, current.id, "Too early"), /publication/);
    await assert.rejects(f.submission.processImages([]), /publication/);
    await assert.rejects(f.submission.processAttachments([]), /publication/);
    release();
    await assert.rejects(publish, /simulated publish/);
    assert.deepEqual(await f.manager.getDraft(), current);
    await edit(f.submission, current.id, "New text");
    assert.match(f.visible(), /New text/);
});

test("a failed multipart edit restores earlier parts and does not advance the draft", async t => {
    const f = await fixture(t);
    const first = await edit(f.submission, null, "One");
    f.controls.failSend = true;
    await assert.rejects(edit(f.submission, first.id, "Expanded ".repeat(900)), /Send failed/);
    assert.match(f.visible(), /One/);
    assert.equal(f.messages.size, 1);
    assert.deepEqual(await f.manager.getDraft(), first);
    f.controls.failSend = false;
    const long = await edit(f.submission, first.id, "Expanded ".repeat(920));
    assert.ok(long.messageIds.length > 1);
    assert.equal(long.messageIds[0], first.messageIds[0]);
    const before = f.visible();
    f.controls.failEdit = long.messageIds[1];
    await assert.rejects(edit(f.submission, long.id, "Unwanted ".repeat(900)), /Edit failed/);
    assert.equal(f.visible(), before);
    assert.deepEqual(await f.manager.getDraft(), long);
    f.controls.failEdit = "";
    f.controls.failFetch = long.messageIds[0];
    await assert.rejects(edit(f.submission, long.id, "No replacement"), /Offline/);
    assert.equal(f.visible(), before);
    f.controls.failFetch = "";
    const small = await edit(f.submission, long.id, "Shorter");
    assert.deepEqual(small.messageIds, first.messageIds);
    assert.equal(f.messages.size, 1);
    f.messages.clear();
    await refreshDraft(f.submission);
    const repaired = await f.manager.getDraft();
    assert.equal(repaired?.id, small.id);
    assert.notEqual(repaired?.messageIds[0], small.messageIds[0]);
    assert.equal(f.messages.size, 1);
    assert.match(f.visible(), /Shorter/);
    const reloaded = await f.reload();
    assert.deepEqual(await reloaded.getRevisionsManager().getDraft(), repaired);
});

test("config save failures never advertise uncommitted text or lose the saved draft", async t => {
    const f = await fixture(t);
    const config = f.submission.getConfigManager();
    const failure = () => t.mock.method(config, "saveConfigOrThrow", async () => { throw new Error("Write failed"); });
    const firstTry = failure();
    await assert.rejects(edit(f.submission, null, "Never stored"), /Write failed/);
    assert.equal(f.manager.getCurrentRevision(), null);
    assert.equal(f.messages.size, 0);
    assert.deepEqual(await fs.readdir(f.files), []);
    firstTry.mock.restore();
    const first = await edit(f.submission, null, "Committed");
    failure();
    await assert.rejects(edit(f.submission, first.id, "Never visible"), /Write failed/);
    assert.deepEqual(await f.manager.getDraft(), first);
    assert.deepEqual(await (await f.reload()).getRevisionsManager().getDraft(), first);
    assert.match(f.visible(), /Committed/);
    assert.equal(f.messages.size, 1);
});

test("restart repairs an interrupted edit token while an unreadable draft stays untouched", async t => {
    const f = await fixture(t);
    const first = await edit(f.submission, null, "One");
    const metadata = await fs.readFile(f.config);
    const second = await edit(f.submission, first.id, "Two");
    await fs.writeFile(f.config, metadata);
    const recovered = await f.reload();
    assert.deepEqual(await recovered.getRevisionsManager().getDraft(), second);
    await assert.rejects(edit(recovered, first.id, "Old edit"), DraftChanged);
    await recovered.save();
    const ref = (await f.readConfig()).revisions[0];
    assert.equal(ref.editId, second.id);
    const filename = path.join(f.files, ref.id + ".json");
    await fs.writeFile(filename, "{broken");
    t.mock.method(console, "error", () => {});
    await assert.rejects(edit(recovered, second.id, "Must fail"), /unreadable/);
    assert.equal(await fs.readFile(filename, "utf8"), "{broken");
    assert.match(f.visible(), /Two/);
});

test("already posted buttons and menus decode and link to the active draft without switching it", async t => {
    const f = await fixture(t);
    const first = await edit(f.submission, null, "Current");
    const events: { content: string; flags: MessageFlags }[] = [];
    const interaction = {
        channelId: threadId, user: { id: editor }, values: ["123"],
        reply: async (event: typeof events[number]) => events.push(event),
    };
    for (const id of ["make-revision-current", "p-history", "p-diff|123|p", "p-diff|123|c", "p-restore|123"]) {
        const args = splitCustomId(id);
        const handler = getButtons().find(button => button.getID() === args.id);
        assert.ok(handler);
        const decoded = handler.customId.read(args.args);
        assert.notEqual(decoded, null);
        await handler.execute(f.holder, interaction as unknown as ButtonInteraction, decoded as never);
    }
    const menu = getMenus().find(menu => menu.getID() === "p-history-menu") as Menu<void> | undefined;
    assert.ok(menu);
    await menu.execute(f.holder, interaction as unknown as AnySelectMenuInteraction, undefined);
    assert.equal(events.length, 6);
    for (const event of events) {
        assert.equal(event.flags, MessageFlags.Ephemeral);
        assert.ok(event.content.includes(`/${threadId}/${first.messageIds[0]}`));
    }
    assert.equal(f.controls.sent, 1);
    assert.deepEqual(await f.manager.getDraft(), first);
});

test("Since you looked highlights the changed draft once without fetching old text", async t => {
    const f = await fixture(t, true);
    const first = await edit(f.submission, null, "Earlier words");
    recordLook(f.submission, editor);
    const latest = await edit(f.submission, first.id, "Updated words");
    const responses: string[] = [];
    const interaction = {
        channelId: threadId, user: { id: editor }, deferred: true,
        deferReply: async () => {}, editReply: async (event: unknown) => responses.push(JSON.stringify(event)),
    } as unknown as ButtonInteraction;
    await new PanelSinceButton().execute(f.holder, interaction);
    await new PanelSinceButton().execute(f.holder, interaction);
    assert.match(responses[0], /draft changed/);
    assert.doesNotMatch(responses[0], /Earlier words|History|rev \d/);
    assert.match(responses[1], /Nothing has changed/);
    assert.equal(f.submission.getConfigManager().getConfig(SubmissionConfigs.LAST_LOOKED)[editor].revisionId, latest.id);
    const panel = JSON.stringify(await renderPanelSections(f.submission));
    assert.match(panel, /p-view/);
    assert.match(panel, /p-since/);
    assert.doesNotMatch(panel, /p-history|p-restore|p-diff/);
});

test("post-setup draft edits get one public summary without private instructions, duplicate saves or old text", async t => {
    const f = await fixture(t, true);
    const first = await edit(f.submission, null, "Earlier draft");
    f.submission.getConfigManager().setConfig(SubmissionConfigs.STATUS, SubmissionStatus.NEED_ENDORSEMENT);
    const updated = await saveDraft(f.submission, {
        type: RevisionType.LLM, parentRevision: first.id, timestamp: Date.now(), records: {description: "Changed copy"}, styles:{}, references: [],
    }, {by: editor, source: "ai-edit", summary: "Private instruction to shorten"});
    assert.equal(f.controls.sent, 2);
    const change = (await f.readConfig()).review_change;
    assert.equal(change.by, editor);
    assert.equal(change.subject, "Draft");
    const content = (f.messages.get(change.messageId) as unknown as {content: string}).content;
    assert.match(content, /edited the draft’s description/);
    assert.doesNotMatch(content, /Private|Earlier|Changed copy/);
    const repeat = await edit(f.submission, updated.id, "Changed copy");
    assert.equal(repeat.id, updated.id);
    await refreshDraft(f.submission);
    await assert.rejects(edit(f.submission, first.id, "Stale"), DraftChanged);
    assert.equal(f.controls.sent, 2);
    assert.equal((await f.readConfig()).revisions.length, 1);
    assert.deepEqual((await f.reload()).getConfigManager().getConfig(SubmissionConfigs.REVIEW_CHANGE), change);
    assert.equal((await fs.readdir(f.files)).length, 1);
});

test("the text action opens its modal, checks access again and preserves old menus", async t => {
    const f = await fixture(t, true);
    await edit(f.submission, null, "An indicator.");
    Object.assign(f.holder, {
        getBot: () => ({client:f.channel.client, getTempDataStore: () => ({})}),
        getSchema: () => ({type:"object",properties:{description:{type:"string"}}}),
    });
    const handler = getButtons().find(item => item.getID() === "p-edit-text");
    const legacy = getMenus().find(menu => menu.getID() === "p-edit-menu") as Menu<void> | undefined;
    assert.ok(handler && legacy);
    const shown:string[] = [], refusals:unknown[]=[];
    let staff = true;
    const control = {
        channelId:threadId, channel:f.channel, user:{id:editor}, member:{user:{id:editor},roles:{cache:new Set()}},
        values:["text"],inGuild:()=>true,inCachedGuild:()=>true,memberPermissions:{has:()=>staff},
        showModal: async (modal:{toJSON():{title:string}}) => shown.push(modal.toJSON().title),
        reply: async (value:unknown) => refusals.push(value),
    };
    const press = async () => handler.execute(f.holder,control as unknown as ButtonInteraction,undefined as never);
    await press();
    await legacy.execute(f.holder,control as unknown as AnySelectMenuInteraction,undefined);
    assert.deepEqual(shown,["Edit draft","Edit draft"]);
    f.holder.getConfigManager().setConfig(GuildConfigs.BOT_FEATURES,["panel","submissionAgent"]);
    const { PanelEditMenu } = await import("../components/menus/PanelEditMenu.js");
    assert.doesNotMatch(JSON.stringify(PanelEditMenu.row(f.holder,control as unknown as ButtonInteraction,f.submission)), /Ask AI to edit/);
    control.values = ["ai"];
    await legacy.execute(f.holder,control as unknown as AnySelectMenuInteraction,undefined);
    assert.deepEqual(shown,["Edit draft","Edit draft","Ask AI to edit"]);
    staff = false;
    f.channel.ownerId = "another";
    await press();
    await legacy.execute(f.holder,control as unknown as AnySelectMenuInteraction,undefined);
    staff = true;
    f.submission.getConfigManager().setConfig(SubmissionConfigs.STATUS,SubmissionStatus.REJECTED);
    await press();
    assert.equal(refusals.length,3);
    assert.equal(shown.length,3);
});

test("the proofreading call refines one receipt, with a stable draft, even when the receipt is no longer the latest", async t => {
    const {onRevisionPosted}=await import("./SubmissionHooks.js");
    const {summarizeAndProofread}=await import("../agent/RevisionAgent.js");
    const f=await fixture(t,true);
    const first=await edit(f.submission,null,"The lever switches the lamp.");
    const cfg=f.submission.getConfigManager();
    cfg.setConfig(SubmissionConfigs.STATUS,SubmissionStatus.NEED_ENDORSEMENT);
    const comparisons: NonNullable<RevisionMeta["review"]>[]=[];
    onRevisionPosted("capture-comparison",async(submission,_revision,meta)=>{
        if (submission===f.submission && meta.review) comparisons.push(meta.review);
    });
    const draft=await edit(f.submission,first.id,"The lever switches the lamp. Releasing it turns the lamp off.");
    const [review]=comparisons;
    assert.ok(review?.notice.messageId);
    const original=f.messages.get(review.notice.messageId)!;
    assert.match(original.content!,/Releasing it turns the lamp off/);
    const byActor="clarified that releasing the lever turns the lamp off";
    const agent=scriptedAgent({structured:{summary:byActor,fixes:[]}});
    Object.assign(f.holder,{
        getBot:()=>({client:f.channel.client,models:agent.models}),
        getSchema:()=>({type:"object",properties:{description:{type:"string"}}}),
    });
    f.holder.getConfigManager().setConfig(GuildConfigs.BOT_FEATURES,["panel","quietBot","submissionAgent"]);
    const later={at:review.notice.at+1,by:editor,subject:"Files" as const,summary:"added a file",messageId:"111111111111111111"};
    cfg.setConfig(SubmissionConfigs.REVIEW_CHANGE,later);
    await summarizeAndProofread(f.submission,draft,review);
    assert.equal(agent.prompts.length,1);
    assert.match(agent.prompts[0],/changed_sections/);
    assert.match(agent.prompts[0],/Releasing it turns the lamp off/);
    assert.equal(original.content,`<@${editor}> ${byActor}.`);
    assert.equal(f.controls.sent,2);
    assert.deepEqual(cfg.getConfig(SubmissionConfigs.REVIEW_CHANGE),later);
    const stored=await (await f.reload()).getRevisionsManager().getDraft();
    assert.deepEqual(stored,{...draft,summary:byActor});
    assert.equal((await fs.readdir(f.files)).length,1);
    assert.doesNotMatch(JSON.stringify(await f.readConfig()) + JSON.stringify(stored),/changed_sections|"before":/);
});

test("an automatic proofreading correction keeps the human summary and never creates its own notice", async t=>{
    const f=await fixture(t,true);
    const first=await edit(f.submission,null,"A lever.");
    f.submission.getConfigManager().setConfig(SubmissionConfigs.STATUS,SubmissionStatus.NEED_ENDORSEMENT);
    const human=await edit(f.submission,first.id,"A lever. It controls the lamp.");
    const before=(await f.readConfig()).review_change;
    await saveDraft(f.submission,{
        type:RevisionType.LLM, parentRevision:human.id, timestamp:human.timestamp,
        records:{description:"A lever. It controls the lamp!"},references:[],styles:{},
    },{by:editor,source:"trivial",summary:human.summary});
    assert.deepEqual((await f.readConfig()).review_change,before);
    assert.equal((await f.manager.getDraft())?.by,editor);
    assert.equal(f.controls.sent,2);
});

test("a draft with its selections and no Crea activity can be reviewed and published",async t=>{
    const f=await fixture(t,true);
    const cfg=f.submission.getConfigManager();
    f.holder.getConfigManager().setConfig(GuildConfigs.CREA_FEATURES,["testWithCrea","publishToCrea"]);
    cfg.setConfig(SubmissionConfigs.AUTHORS,[]);
    cfg.setConfig(SubmissionConfigs.ARCHIVE_CHANNEL_ID,"100000000000000123");
    cfg.setConfig(SubmissionConfigs.TAGS,[]);
    cfg.setConfig(SubmissionConfigs.IMAGES,[]);
    cfg.setConfig(SubmissionConfigs.ATTACHMENTS,[]);
    await edit(f.submission,null,"Ready without a Crea test.");
    assert.equal(cfg.getConfig(SubmissionConfigs.CREA_RECORD),null);
    assert.equal(cfg.getConfig(SubmissionConfigs.CREA_PUBLISH),null);
    assert.ok(f.submission.isPublishable(true));
    assert.ok(f.submission.isPublishable());
});

test("a summary made from the sections that changed", () => {
    assert.equal(describeChange(null, { description: "a" }), "first draft");
    assert.equal(describeChange({ description: "a", rates: "1" }, { description: "b", rates: "1", "setup-guide": "x" }), "edited description; added setup guide");
    assert.equal(describeChange({ a: "1", b: "1", c: "1", d: "1" }, { a: "2", b: "2", c: "2", d: "2" }), "edited a, b, c and 1 more");
    assert.equal(describeChange({ a: ["x"] }, { a: ["x"] }), "no text changes");
});

test("the confirmed session follows a successful design publish in a separate commit and skip never reuses consent", async t => {
    const f = await fixture(t);
    const {privateKey:key} = generateKeyPairSync("ed25519");
    f.holder.getConfigManager().setConfig(GuildConfigs.CREA_FEATURES, ["testWithCrea","publishToCrea"]);
    const folder = path.dirname(f.config);
    const choice = {by:editor, role:"editor" as const, name:"Editor", at:11, leaveOut:[4]};
    const expected = "b".repeat(64);
    const exports: string[] = [], commits: string[][] = [];
    const repo = {
        addOrUpdateEntryFromSubmission: async () => ({newEntryData:{}}),
        updateSubmissionFromEntryData: () => {},
        findEntryBySubmissionId: async () => ({entryRef:{path:"FLS010",code:"FLS010"},channel:{getFolderPath:()=>folder}}),
        withRepoLock: (work:()=>unknown) => work(),
        commitAndPush: async (_msg:string, paths:string[]) => {commits.push(paths);return true;},
        getLastPushError: () => null,
    };
    Object.assign(f.holder, {
        getGuild:()=>({id:f.holder.getGuildId()}), getBot:()=>({getCreaGrantKey:()=>key}),
        getRepositoryManager:()=>repo, getSubmissionsManager:()=>({cachedSubmission:()=>f.submission}),
    });
    t.mock.method(f.submission,"statusUpdated", async ()=>{});
    t.mock.method(f.submission,"areEndorsersRequired",()=>false);
    t.mock.method(globalThis, "fetch", async (_url:string, init:RequestInit) => {
        const args = JSON.parse(Buffer.from(JSON.parse(String(init.body)).message.split(".")[1],"base64url").toString());
        exports.push(args.part ?? args.kind);
        if (args.kind === "export") {
            assert.equal(args.expected,expected);
            assert.deepEqual(args.leaveOut,[4]);
            assert.deepEqual((await f.readConfig()).crea_publish,choice);
            assert.equal((await f.readConfig()).status,SubmissionStatus.ACCEPTED);
            return Response.json({state:"done",job:"J".repeat(22),revision:"base:1@2",message:null,leftOut:[4],needed:[],bytes:4});
        }
        assert.equal(args.kind,"exportFetch");
        return args.part==="zip" ? new Response("copy") : Response.json({format:"crea-index/1"});
    });
    const result = await f.submission.publish(true,false,false,undefined,undefined,{choice,expected});
    assert.equal(await result.exporting,"published");
    assert.deepEqual(exports,["export","zip","index"]);
    assert.deepEqual(commits.map(files=>files.map(file=>path.relative(folder,file))),[["FLS010/crea/session.crea.zip","FLS010/crea/index.json"]]);
    assert.equal((await f.submission.publish(true,false,false,undefined,undefined,"skip")).exporting,undefined);
    assert.equal(exports.length,3);
    assert.equal(await fs.readFile(path.join(folder,"FLS010/crea/session.crea.zip"),"utf8"),"copy");
    assert.deepEqual((await f.reload()).getConfigManager().getConfig(SubmissionConfigs.CREA_PUBLISH),choice);
});

test("a lost progress message or archive notice cannot undo a published or retracted status after restart", async t => {
    const f = await fixture(t);
    const C = SubmissionConfigs;
    const post = { forumId: "forum", threadId: "published", threadURL: "https://discord.com/channels/1/2",
        continuingMessageIds: [], uploadMessageId: "" };
    const config = f.submission.getConfigManager();
    config.setConfig(C.STATUS, SubmissionStatus.WAITING);
    await f.submission.save(true);
    const announcements: string[] = [];
    const report = async () => {
        announcements.push((await f.readConfig())[C.STATUS.id]);
        throw new Error("archive log unavailable");
    };
    Object.assign(f.holder, {
        getRepositoryManager: () => ({
            addOrUpdateEntryFromSubmission: async () => ({ newEntryData: { post } }),
            updateSubmissionFromEntryData: () => config.setConfig(C.POST, post),
            retractSubmission: async () => { config.setConfig(C.POST, null); return { oldEntryData: { post } }; },
        }),
        logUpdate: report, logRetraction: report,
    });
    const redraws = t.mock.method(f.submission, "statusUpdated", async () => {});
    t.mock.method(f.submission, "areEndorsersRequired", () => true);
    t.mock.method(console, "warn", () => {});
    await f.submission.publish(false, false, false, undefined, async () => { throw new Error("progress unavailable"); });
    const published = (await f.reload()).getConfigManager();
    assert.equal(published.getConfig(C.STATUS), SubmissionStatus.ACCEPTED);
    assert.equal(published.getConfig(C.POST)?.threadId, post.threadId);
    assert.equal(published.getConfig(C.IS_LOCKED), true);
    await f.submission.retract();
    const retracted = (await f.reload()).getConfigManager();
    assert.equal(retracted.getConfig(C.STATUS), SubmissionStatus.RETRACTED);
    assert.equal(retracted.getConfig(C.POST), null);
    assert.deepEqual(announcements, [SubmissionStatus.ACCEPTED, SubmissionStatus.RETRACTED]);
    assert.equal(redraws.mock.callCount(), 2);
    assert.equal(f.submission.publishingInProgress, false);
});
