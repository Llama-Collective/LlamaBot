import "../testing/nativeStubs.js";
import { test } from "node:test";
import assert from "node:assert/strict";
import { MessageFlags, type AnyThreadChannel, type ButtonInteraction, type Message, type MessageReplyOptions } from "discord.js";
import { ConfigManager } from "../config/ConfigManager.js";
import { SubmissionConfigs as C } from "../submissions/SubmissionConfigs.js";
import { SubmissionStatus } from "../submissions/SubmissionStatus.js";
import { AuthorType } from "../submissions/Author.js";
import type { Submission } from "../submissions/Submission.js";
import type { Attachment } from "../submissions/Attachment.js";
import { fakeGuild } from "../testing/FakeGuild.js";
import { splitCustomId } from "../components/CustomIds.js";
import { CandidateIds } from "./CandidateIds.js";
import { decided } from "./CandidateRules.js";
import { runMessageHooks } from "../submissions/SubmissionHooks.js";
import { outbound } from "../ui/Outbound.js";
import { page } from "../ui/Design.js";
const { captureMessage } = await import("./CandidateCapture.js");
const { UploadPromptButton } = await import("./CandidateComponents.js");
const { addCandidate, candidatesView, dismissCandidate, replaceCandidate } = await import("./CandidatesView.js");
const { askAboutUpload, currentUpload, leaveUploadOut, reconcileUploadPrompts, retireQuietPrompts, uploadRemoved } =
    await import("./UploadPrompt.js");

const actor = "100000000000000001",
    bot = "200000000000000002",
    room = "300000000000000003";
const first = "400000000000000004",
    second = "400000000000000005";

let guildCounter = 100000000000000100n;
const designer = { id: actor, type: AuthorType.DiscordInGuild, username: "sol", displayName: "Sol", iconURL: "" } as const;
function fixture() {
    const holder = fakeGuild(["panel", "fileCandidates", "quietBot"], String(++guildCounter));
    const cfg = new ConfigManager("never-written.json");
    cfg.setConfig(C.AUTHORS, [designer]);
    const guildId = holder.getGuildId();
    const deleted: string[] = [],
        edited: string[] = [],
        replies: MessageReplyOptions[] = [];
    const sent = new Map<string, Message>();
    const originals = new Map<string, Message>();
    let fetchError: number | undefined;
    const thread = {
        guildId,
        id: room,
        ownerId: actor,
        isThread: () => true,
        messages: {
            fetch: async ({ message, force }: { message: string; force: boolean }) => {
                assert.equal(force, true);
                if (fetchError) throw { code: fetchError };
                const result = sent.get(message) ?? originals.get(message);
                if (!result) throw { code: 10008 };
                return result;
            },
        },
    } as unknown as AnyThreadChannel;
    const refresh = async () => reconcileUploadPrompts(sub, thread);
    const sub = {
        getId: () => room,
        getGuildHolder: () => holder,
        getConfigManager: () => cfg,
        getSubmissionChannel: async () => thread,
        statusUpdated: refresh,
        save: async () => {},
        processAttachments: async (files: Attachment[]) => {
            cfg.setConfig(C.ATTACHMENTS, files);
            return files;
        },
        checkReview: async () => {},
        getRevisionsManager: () => ({ getCurrentRevision: () => null }),
    } as unknown as Submission;
    Object.assign(holder, {
        getBot: () => ({ client: { user: { id: bot } } }),
        getSubmissionsManager: () => ({ getSubmission: async () => sub }),
    });
    function source(id = first, num = 2) {
        const attachments = new Map(
            Array.from({ length: num }, (_, index) => {
                const key = String(600000000000000000n + BigInt(index) + (id === first ? 0n : 100n));
                const name = `upload-${id.slice(-1)}-${index}.litematic`;
                return [
                    key,
                    {
                        id: key,
                        name,
                        contentType: "application/octet-stream",
                        size: 321,
                        url: `https://cdn.discordapp.com/attachments/${room}/${key}/${name}`,
                    },
                ];
            })
        );
        const original = {
            id,
            guildId,
            channelId: room,
            channel: thread,
            attachments,
            messageSnapshots: new Map(),
            content: "",
            createdTimestamp: 101,
            author: { id: actor, username: "Sol", displayAvatarURL: () => "" },
            reply: async (data: MessageReplyOptions) => {
                replies.push(data);
                const promptId = String(700000000000000000n + BigInt(replies.length));
                const buttons = JSON.parse(JSON.stringify(data.components))[0].components;
                const reply = {
                    id: promptId,
                    guildId,
                    channel: thread,
                    channelId: room,
                    author: { id: bot },
                    reference: { messageId: id, channelId: room },
                    components: [{ components: buttons.map((b: { custom_id: string }) => ({ customId: b.custom_id })) }],
                    delete: async () => deleted.push(promptId),
                    edit: async () => edited.push(promptId),
                } as unknown as Message;
                sent.set(promptId, reply);
                return reply;
            },
            delete: async () => assert.fail("an original upload was touched"),
        } as unknown as Message;
        originals.set(id, original);
        return original;
    }
    function click(message: Message, id = actor) {
        const output: unknown[] = [];
        const interaction = {
            message,
            channel: thread,
            channelId: room,
            user: { id },
            member: { user: { id }, roles: { cache: new Set() } },
            inGuild: () => true,
            inCachedGuild: () => true,
            memberPermissions: { has: () => false },
            reply: async (data: unknown) => output.push(data),
            update: async (data: unknown) => output.push(data),
            deferUpdate: async () => {
                interaction.deferred = true;
            },
            editReply: async (data: unknown) => output.push(data),
            followUp: async (data: unknown) => output.push(data),
        } as unknown as ButtonInteraction;
        return { interaction, output };
    }
    return {
        cfg,
        holder,
        sub,
        thread,
        refresh,
        source,
        click,
        deleted,
        edited,
        replies,
        sent,
        files: () => cfg.getConfig(C.CANDIDATES),
        fetchError: (code?: number) => {
            fetchError = code;
        },
    };
}

test("only credited authors get questions, even if the uploader owns the thread and can edit it", async () => {
    const f = fixture();
    const other = "900000000000000009";
    for (const [i, authors] of [
        null,
        [],
        [{ ...designer, id: other }],
        [{ ...designer, dontDisplay: true }],
        [{ type: AuthorType.Unknown, username: designer.username } as const],
    ].entries()) {
        f.cfg.setConfig(C.AUTHORS, authors);
        await runMessageHooks(f.sub, f.source(String(BigInt(first) + BigInt(i)), 1));
    }
    assert.equal(f.replies.length, 0);
    assert.equal(f.files().length, 5);
    assert.ok(f.files().every((file) => file.state === "open" && !file.promptId));
    f.cfg.setConfig(C.AUTHORS, [designer, { ...designer, id: other }]);
    const input = f.source("800000000000000008", 1);
    Object.assign(input.author, { id: other });
    await runMessageHooks(f.sub, input);
    assert.equal(f.replies.length, 1);
    const [prompt] = f.sent.values();
    assert.ok(currentUpload(f.sub, prompt, input.id));
    f.cfg.setConfig(C.AUTHORS, [designer]);
    assert.equal(currentUpload(f.sub, prompt, input.id), false);
    await f.refresh();
    assert.deepEqual(f.deleted, [prompt.id]);
    assert.ok(f.files().every((file) => file.state === "open" && !file.promptId));
});

test("a visible Discord credit from a legacy submission still gets the upload question", async () => {
    const f = fixture();
    f.cfg.setConfig(C.AUTHORS, [{ ...designer, type: "discord-in-server" }] as never);
    await runMessageHooks(f.sub, f.source());
    assert.equal(f.replies.length, 1);
});

test("one silent reply per new author batch, no replay or starter, quiet threads and old lookups stay silent", async () => {
    const f = fixture();
    const input = f.source();
    await runMessageHooks(f.sub, input);
    await runMessageHooks(f.sub, input);
    await askAboutUpload(f.sub, input);
    assert.equal(f.replies.length, 1);
    assert.equal(f.replies[0].flags, MessageFlags.SuppressNotifications);
    assert.deepEqual(f.replies[0].allowedMentions, { parse: [], repliedUser: false });
    assert.match(f.replies[0].content!, /any of these files/);
    assert.equal(f.files().length, 2);
    assert.ok(f.files().every((c) => c.promptId && f.sent.has(c.promptId)));
    const before = f.files();
    for (const overrides of [
        { author: { bot: true } },
        { webhookId: "other" },
        { id: room },
        { channelId: "other" },
        { guildId: "elsewhere" },
    ])
        await runMessageHooks(f.sub, Object.assign(f.source(second), overrides));
    assert.deepEqual(f.files(), before);
    await captureMessage(f.sub, f.source(second));
    await runMessageHooks(f.sub, f.source(second));
    assert.equal(f.replies.length, 1);
    const quiet = fixture();
    quiet.cfg.setConfig(C.QUIET, true);
    await runMessageHooks(quiet.sub, quiet.source());
    assert.equal(quiet.replies.length, 0);
    assert.equal(quiet.files().length, 2);
    const closed = fixture();
    closed.cfg.setConfig(C.STATUS, SubmissionStatus.ACCEPTED);
    await runMessageHooks(closed.sub, closed.source());
    assert.equal(closed.replies.length, 0);
});

test("the normal thread cap and quiet mode leave every upload in More while clearing only the bot's prompts", async () => {
    const f = fixture();
    for (let n = 0; n < 5; n++) await runMessageHooks(f.sub, f.source(String(BigInt(first) + BigInt(n)), 1));
    assert.equal(f.files().length, 5);
    assert.equal(f.replies.length, 3);
    f.cfg.setConfig(C.QUIET, true);
    await retireQuietPrompts(f.sub);
    assert.deepEqual(f.deleted, [...f.sent.keys()]);
    assert.ok(f.files().every((file) => file.state === "open" && !file.promptId));
});

test("the choice checks edit access, opens only that upload, and leaves unrelated or adopted files alone", async () => {
    const f = fixture();
    await runMessageHooks(f.sub, f.source(first, 3));
    await runMessageHooks(f.sub, f.source(second, 1));
    const [a, b] = [...f.sent.values()];
    const button = new UploadPromptButton();
    assert.match(f.replies[1].content!, /this file/);
    for (const who of ["visitor", actor]) {
        const { interaction, output } = f.click(a, who);
        await button.execute(f.holder, interaction, { messageId: first, action: who === actor ? "review" : "skip" });
        const shown = JSON.stringify(output);
        if (who === actor) {
            assert.match(shown, /upload-4-0/);
            assert.doesNotMatch(shown, /upload-5-0/);
        } else assert.match(shown, /Only the post/);
    }
    assert.ok(f.files().every((c) => c.state === "open"));
    const [initial, ...rest] = f.files();
    f.cfg.setConfig(C.CANDIDATES, [decided(initial, "adopted", actor, 1), ...rest]);
    const { interaction } = f.click(a);
    await button.execute(f.holder, interaction, { messageId: first, action: "skip" });
    assert.equal(interaction.deferred, true);
    assert.deepEqual(
        f.files().map((c) => c.state),
        ["adopted", "dismissed", "dismissed", "open"]
    );
    assert.deepEqual(f.deleted, [a.id]);
    assert.equal(await leaveUploadOut(f.sub, a, first, actor), false);
    assert.equal(currentUpload(f.sub, a, second), false);
    assert.equal(currentUpload(f.sub, b, second), true);
    assert.equal(await leaveUploadOut(f.sub, b, second, actor), true);
    assert.deepEqual(f.deleted, [a.id, b.id]);
    assert.ok(f.files().every((c) => !c.promptId));
});

test("a replacement gets one durable notice, independent of decisions about the other upload", async () => {
    const f = fixture();
    const notices: string[] = [];
    Object.assign(f.thread, {
        isSendable: () => true,
        send: async ({ content }: { content: string }) => {
            notices.push(content);
            return { id: "900000000000000019" };
        },
    });
    f.cfg.setConfig(C.STATUS, SubmissionStatus.NEED_ENDORSEMENT);
    f.cfg.setConfig(C.ATTACHMENTS, [
        { id: "previous", name: "earlier.litematic", contentType: "application/octet-stream" },
    ] as never);
    await runMessageHooks(f.sub, f.source());
    const [a, b] = f.files();
    const { interaction } = f.click([...f.sent.values()][0]);
    const replace = () => replaceCandidate(interaction, f.sub, { messageId: first }, a.id, "previous");
    const process = f.sub.processAttachments;
    f.sub.processAttachments = async () => {
        f.sub.processAttachments = process;
        throw Error("unavailable");
    };
    await replace();
    assert.equal(notices.length, 0);
    assert.equal(f.cfg.getConfig(C.ATTACHMENTS)?.[0].id, "previous");
    await replace();
    assert.deepEqual(notices, ["<@" + actor + "> replaced `earlier.litematic` with " + a.url]);
    assert.equal(f.deleted.length, 0);
    await replace();
    await dismissCandidate(interaction, f.sub, { messageId: first }, b.id);
    assert.equal(notices.length, 1);
    assert.deepEqual(f.deleted, [a.promptId]);
});

test("add and dismiss retire the question only on the final decision, including after reload", async () => {
    const f = fixture();
    await runMessageHooks(f.sub, f.source());
    const [a, b] = f.files();
    const { interaction } = f.click([...f.sent.values()][0]);
    await addCandidate(interaction, f.sub, { messageId: first }, a.id);
    assert.equal(f.files()[0].state, "adopted");
    assert.equal(f.cfg.getConfig(C.ATTACHMENTS)?.length, 1);
    assert.equal(f.deleted.length, 0);
    f.cfg.setConfig(C.CANDIDATES, JSON.parse(JSON.stringify(f.files())));
    await dismissCandidate(interaction, f.sub, { messageId: first }, b.id);
    assert.equal(f.files()[1].state, "dismissed");
    assert.deepEqual(f.deleted, [a.promptId]);
    await f.refresh();
    assert.equal(f.deleted.length, 1);
});

test("using a regular picker, removing a source or closing a submission retires just the corresponding reply", async () => {
    const f = fixture();
    await runMessageHooks(f.sub, f.source(first, 1));
    await runMessageHooks(f.sub, f.source(second, 1));
    const [a, b] = f.files();
    f.cfg.setConfig(C.ATTACHMENTS, [{ id: a.id.split(":")[1] }] as never);
    await f.refresh();
    assert.equal(f.files()[0].state, "adopted");
    assert.deepEqual(f.deleted, [a.promptId]);
    await uploadRemoved(f.sub, f.thread, second);
    assert.deepEqual(f.deleted, [a.promptId, b.promptId]);
    const g = fixture();
    await runMessageHooks(g.sub, g.source());
    g.cfg.setConfig(C.STATUS, SubmissionStatus.REJECTED);
    await g.refresh();
    assert.equal(g.deleted.length, 1);
    assert.equal(g.files()[0].state, "open");
});

test("wrong receipts are inert, failed fetches retry, missing prompts clear and a delete error clears the controls", async () => {
    const f = fixture();
    await runMessageHooks(f.sub, f.source(first, 1));
    const [prompt] = f.sent.values();
    for (const change of [
        { channelId: "x" },
        { guildId: "other" },
        { author: { id: "other" } },
        { id: first },
        { webhookId: "relay" },
        { reference: { messageId: second, channelId: room } },
        { components: [] },
    ]) {
        assert.equal(currentUpload(f.sub, Object.assign({}, prompt, change), first), false);
    }
    assert.equal(f.deleted.length, 0);
    f.fetchError(50013);
    f.cfg.setConfig(C.STATUS, SubmissionStatus.RETRACTED);
    await f.refresh();
    assert.equal(f.files()[0].promptId, prompt.id);
    f.fetchError();
    Object.assign(prompt, {
        delete: async () => {
            throw new Error("denied");
        },
    });
    await f.refresh();
    assert.deepEqual(f.edited, [prompt.id]);
    assert.equal(f.files()[0].promptId, undefined);
    const g = fixture();
    await runMessageHooks(g.sub, g.source());
    g.fetchError(10008);
    await uploadRemoved(g.sub, g.thread, first);
    assert.equal(g.files()[0].promptId, undefined);
    assert.equal(g.deleted.length, 0);
});

test("all ten uploads are reachable without crossing batches and controls survive maximum-length Discord IDs", async () => {
    const f = fixture();
    await runMessageHooks(f.sub, f.source(first, 10));
    await runMessageHooks(f.sub, f.source(second, 1));
    const seen = new Set<string>();
    for (let offset = 0; offset < 3; offset++) {
        const view = candidatesView(f.sub, { messageId: first, offset }, true);
        await outbound(await page(view), "exact");
        for (const row of view.sections!) seen.add(row.label!);
        for (const control of view.controls![0].components) {
            const id = control.toJSON();
            assert.ok("custom_id" in id);
            const next = CandidateIds.page.read(splitCustomId(id.custom_id).args);
            assert.ok(next && "messageId" in next && next.messageId === first);
        }
    }
    assert.equal(seen.size, 10);
    assert.ok([...seen].every((s) => s.includes("upload-4")));
    const max = "1".repeat(20);
    const choice = { where: { messageId: max, offset: 2 }, candidateId: max + ":" + max, target: max };
    const id = CandidateIds.replace.write(choice);
    assert.ok(id.length <= 100);
    assert.deepEqual(CandidateIds.replace.read(splitCustomId(id).args), choice);
    assert.equal(CandidateIds.prompt.read([first, "skip", "extra"]), null);
    assert.equal(CandidateIds.prompt.read([first, "delete"]), null);
});

test("Compare uses a private download and never consumes another comparison’s ZIP or opens the thread", async t => {
    const { compareCandidate } = await import("./CandidatesView.js");
    const fs = await import("node:fs/promises");
    const path = await import("node:path");
    const folder = await fs.mkdtemp(path.resolve(".test-compare-"));
    t.after(() => fs.rm(folder, { recursive: true, force: true }));
    const f = fixture();
    const source = f.source(first, 1);
    const [candidate] = await captureMessage(f.sub, source);
    const upload = [...source.attachments.values()][0];
    Object.assign(upload, { name: "timeline.zip", url: `https://cdn.discordapp.com/attachments/${room}/${upload.id}/timeline.zip` });
    f.cfg.setConfig(C.CANDIDATES, [{ ...candidate, name: upload.name, url: upload.url, kind: "zip" }]);
    await fs.mkdir(path.join(folder, "candidates"));
    const other = path.join(folder, "candidates", upload.id + "-timeline.crea.zip");
    await fs.writeFile(other, "pending comparison");
    const refresh = t.mock.fn(async () => { throw new Error("offline"); });
    t.mock.method(console, "error", () => {});
    Object.assign(f.holder, { getBot: () => ({ client: { rest: { post: refresh } } }) });
    Object.assign(f.sub, { getTempFolder: () => folder });
    const channel = t.mock.method(f.sub, "getSubmissionChannel");
    const { interaction, output } = f.click(source);
    Object.assign(interaction, { deferReply: async () => {} });
    await compareCandidate(interaction, f.sub, candidate.id);
    assert.equal(refresh.mock.callCount(), 1);
    assert.equal(channel.mock.calls[0].arguments[0], true);
    assert.match(String(output.at(-1)), /Could not read/);
    assert.equal(await fs.readFile(other, "utf8"), "pending comparison");
    assert.deepEqual(await fs.readdir(folder), ["candidates"]);
    assert.equal(f.files()[0].summary, undefined);
});
