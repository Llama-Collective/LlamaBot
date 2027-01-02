import "../testing/nativeStubs.js";
import {scriptedAgent} from "../testing/AgentScript.js";
import assert from "node:assert/strict";
import test from "node:test";
import { ChannelType, Collection, MessageType, PermissionFlagsBits as P, PermissionsBitField, RESTJSONErrorCodes,
    type GuildForumThreadCreateOptions, type Message, type MessageReplyOptions, type TextThreadChannel } from "discord.js";
import { fakeGuild } from "../testing/FakeGuild.js";
import { GuildConfigs } from "../config/GuildConfigs.js";
import { ConfigManager } from "../config/ConfigManager.js";
import { BotStateConfigs } from "../features/BotState.js";
import type { Submission } from "../submissions/Submission.js";
import type { GuildEventServices } from "../guild/GuildEvents.js";
import { WorkQueue } from "../utils/WorkQueue.js";
import { AuthorType } from "../submissions/Author.js";

const { GuildEvents } = await import("../guild/GuildEvents.js");
const { SubmissionConfigs } = await import("../submissions/SubmissionConfigs.js");
const { forgetConversationThread } = await import("./ConversationSubmission.js");
const { memberCanEditSubmission } = await import("../permissions/Permissions.js");
const { readTurnSnapshot } = await import("../review/TurnSnapshot.js");
const { EditorRotation } = await import("../guild/EditorRotation.js");
const { getAllAttachments } = await import("../utils/attachments/AttachmentSources.js");

const id = (i: number) => String(1500000000000000000n + BigInt(i));
const gid = id(1), cid = id(2), botId = id(3), forumId = id(4), staffId = id(5);
const command = `<@${botId}> make a submission from this conversation title: Chest sorter`;

function fixture() {
    const holder = fakeGuild(["conversationSubmissions", "panel"], gid);
    const guildConfig = holder.getConfigManager();
    guildConfig.setConfig(GuildConfigs.EDITOR_ROLE_IDS, ["editors"]);
    guildConfig.setConfig(GuildConfigs.ENDORSE_ROLE_IDS, ["endorsers"]);
    const state = holder.getBotState();
    let saves = 0;
    state.saveConfigOrThrow = async () => { saves++; };
    const member = { id: staffId, user: { bot: false, id: staffId }, roles: { cache: new Set(["editors"]) }, permissions: new PermissionsBitField() };
    const me = { id: botId, roles: { botRole: { id: id(88) } } };
    const fields = new ConfigManager("conversation-unused.json");
    let draft: { id: string; timestamp: number } | null = null;
    const controls = { chat: 0, history: 0, spam: false, failInit: false, lookupError: 0, changed: false, withdrawn: false,
        model: 0, intents: 0, init: 0, memberFetch: 0, loseRole: false, disable: false, noForumAccess: false };
    const queue = new WorkQueue();
    const forumPosts: GuildForumThreadCreateOptions[] = [];
    const replies: MessageReplyOptions[] = [];
    const edits: string[] = [];
    const draftRecords: unknown[] = [];
    const thread = {
        id: id(500), isThread: () => true, guildId: gid, parentId: forumId, ownerId: botId, url: `https://discord.com/channels/${gid}/${id(500)}`,
        archived: false, permissionsFor: () => new PermissionsBitField(P.Administrator),
    };
    const submission = {
        getConfigManager: () => fields, getGuildHolder: () => holder, getId: () => thread.id, getSubmissionChannel: async () => thread,
        areEndorsersRequired: () => false, run: queue.run.bind(queue),
        getRevisionsManager: () => ({ getCurrentRevision: () => draft, getRevisionById: async (key: string) => key === draft?.id ? draft : null }),
        init: async (data: NonNullable<Parameters<Submission["init"]>[0]>) => {
            controls.init++;
            fields.setConfig(SubmissionConfigs.CONVERSATION, data.source);
            if (controls.failInit) throw new Error("test interruption");
            draft = { id: id(501), timestamp: Date.now() };
            draftRecords.push(data.records);
        },
    } as unknown as Submission;
    const roles = { everyone: { id: gid } };
    const permissions = new PermissionsBitField(P.ViewChannel | P.ReadMessageHistory | P.SendMessages | P.SendMessagesInThreads | P.EmbedLinks | P.AttachFiles);
    const overwrites = () => ({ cache: new Collection<string, { id: string; type: number; allow: PermissionsBitField; deny: PermissionsBitField }>() });
    const forum = {
        id: forumId, type: ChannelType.GuildForum, guildId: gid, nsfw: false, guild: { roles },
        availableTags: [{ id: id(11), name: "New" }], permissionOverwrites: overwrites(),
        permissionsFor: () => controls.noForumAccess ? new PermissionsBitField() : permissions,
        threads: { create: async (options: GuildForumThreadCreateOptions) => { forumPosts.push(options); return thread; } },
    };
    const input = (i: number, text: string, bot = false) => ({
        id: id(i), channelId: cid, guildId: gid, type: MessageType.Default, author: { id: bot ? botId : id(1000 + i), bot },
        createdTimestamp: 900_000 + i, content: text, attachments: new Collection(), messageSnapshots: new Collection(),
    });
    const history = [
        input(31, "The sorter uses two hoppers. @everyone ||secret||"),
        input(32, "I built a filter for it. <@123>"),
        input(33, "bot material", true), input(34, command), input(35, "/private"),
        { ...input(36, "copied from another channel"), messageSnapshots: new Map([["x", true]]) },
        { ...input(37, "webhook"), webhookId: "x" }, { ...input(38, "system"), system: true },
    ];
    const source = {
        id: cid, guildId: gid, guild: { roles }, type: ChannelType.GuildText as ChannelType, nsfw: false,
        isThread: () => source.type === ChannelType.PublicThread || source.type === ChannelType.PrivateThread,
        parentId: null as string | null, permissionsFor: () => permissions, permissionOverwrites: overwrites(),
        messages: {
            fetch: async (args: { message?: string; before: string }) => {
                if (args.message) return controls.withdrawn ? null : { author: member.user, content: command };
                controls.history++;
                const supplied = history.filter(item => BigInt(item.id) < BigInt(args.before));
                if (controls.changed && controls.history > 1) supplied[0] = { ...supplied[0], content: "Changed" };
                return new Collection(supplied.map(item => [item.id, item]));
            },
        },
    };
    const guild = {
        id: gid, roles, members: {
            me, fetch: async () => {
                controls.memberFetch++;
                if (controls.loseRole && controls.model) member.roles.cache.clear();
                return member;
            },
        },
        channels: { fetch: async (key: string) => {
            if (key === cid) return source;
            if (key === forumId) return forum;
            if (controls.lookupError) throw { code: controls.lookupError };
            return key === thread.id ? thread : null;
        } },
    };
    const client = { user: { id: botId } };
    Object.assign(holder, {
        getSubmissionsChannelId: () => forumId, getGuild: () => guild,
        getSubmissionsManager: () => ({ getOrMakeSubmission: async () => ({ submission }), getSubmission: async () => submission }),
        getBot: () => ({ client, models: scriptedAgent(prompt => {
            if (prompt.includes("Identify the current Discord request")) {
                controls.intents++;
                return {structured: {operation: "submit"}};
            }
            controls.model++;
            if (controls.disable) guildConfig.setConfig(GuildConfigs.BOT_FEATURES, []);
            return {structured: {title: "", sections: [], evidence: []}};
        }).models }),
        getSchema: () => ({ properties: { description: { type: "string" } } }),
    });
    const events = new GuildEvents(holder, {
        antiSpam: { handleMessage: async () => controls.spam },
        chat: { handleMessage: async () => { controls.chat++; } },
        autoLookup: { handleMessageReferences: async () => {} }, thanks: { handleThanks: async () => {} },
    } as unknown as GuildEventServices);
    const send = (overrides: object = {}) => events.handleMessage({
        client, guild, guildId: gid, inGuild: () => true, member, channelId: cid, channel: source, author: member.user,
        content: command, createdTimestamp: 1_000_000, id: id(100), type: MessageType.Default,
        reply: async (options: MessageReplyOptions) => {
            replies.push(options);
            return { edit: async (answer: { content: string }) => { edits.push(answer.content); } };
        }, ...overrides,
    } as unknown as Message<true>);
    return { holder, guildConfig, fields, member, source, forum, controls, thread, submission, send, replies, edits, forumPosts, draftRecords, state, saves: () => saves };
}

test("the gateway creates one editable draft, keeps original contributors distinct from staff and returns one silent link", async () => {
    const f = fixture();
    await f.send({ reference: { messageId: id(31), channelId: cid, guildId: gid } });
    assert.equal(f.controls.intents, 1);
    assert.equal(f.controls.chat, 0);
    assert.equal(f.forumPosts.length, 1);
    const post = f.forumPosts[0];
    assert.equal(post.name, "Chest sorter");
    assert.deepEqual(post.appliedTags, [id(11)]);
    assert.ok("content" in post.message);
    assert.match(post.message.content!, /First/);
    assert.ok(post.message.content?.includes(id(31)) && post.message.content.includes(id(32)));
    assert.doesNotMatch(post.message.content!, /system|webhook|copied|bot material|@everyone|secret|private|<@123>/);
    assert.deepEqual(post.message.allowedMentions, { parse: [], repliedUser: false });
    assert.equal(f.replies.length, 1);
    assert.equal(f.replies[0].allowedMentions?.repliedUser, false);
    assert.match(f.edits[0], /Draft created/);
    assert.ok(f.edits[0].includes(f.thread.url));
    assert.deepEqual(f.draftRecords, [{ description: "The sorter uses two hoppers.\nI built a filter for it." }]);
    assert.equal(f.fields.getConfig(SubmissionConfigs.AUTHORS), null);
    assert.deepEqual(f.fields.getConfig(SubmissionConfigs.ENDORSERS), []);
    const origin = f.fields.getConfig(SubmissionConfigs.CONVERSATION)!;
    assert.equal(origin.requestedBy, staffId);
    assert.deepEqual(origin.messages, [id(31), id(32)]);
    assert.deepEqual(origin.contributors, [id(1031), id(1032)]);
    assert.deepEqual(origin.candidates, [id(1031)]);
    const turn = await readTurnSnapshot(f.submission);
    assert.deepEqual(turn.authors, [staffId]);
    assert.ok(turn.missingSettings.includes("authors"));
    const member = f.member as unknown as Parameters<typeof memberCanEditSubmission>[0];
    const rotation = new EditorRotation(f.holder);
    assert.equal(rotation.canReview(f.submission, f.thread as unknown as TextThreadChannel, member), false);
    f.member.roles.cache.clear();
    assert.equal(memberCanEditSubmission(member, f.submission, botId), false);
    assert.equal(f.saves(), 1);
    assert.doesNotMatch(JSON.stringify(f.state.getConfig(BotStateConfigs.CONVERSATION_THREADS)), /sorter|filter/i);
});

test("ordinary chat, implicit mentions, forwarded text, anti-spam and a disabled feature do not create a submission", async () => {
    const f = fixture();
    await f.send({ content: "what about this?", reference: { messageId: id(31) } });
    await f.send({ content: `<@${botId}> how can I make a submission?` });
    assert.equal(f.controls.chat, 1);
    await f.send({ author: { bot: true } });
    await f.send({ messageSnapshots: new Map([[id(31), true]]) });
    await f.send({ webhookId: "webhook" });
    f.controls.spam = true;
    await f.send();
    f.controls.spam = false;
    f.guildConfig.setConfig(GuildConfigs.BOT_FEATURES, []);
    await f.send();
    assert.equal(f.controls.history, 0);
    assert.equal(f.forumPosts.length, 0);
    assert.equal(f.replies.length, 0);
});

test("non-staff never read history or invoke the model. Guild moderators and administrators can submit", async () => {
    for (const role of ["endorsers", "members"]) {
        const f = fixture();
        f.member.roles.cache = new Set([role]);
        await f.send();
        assert.equal(f.controls.history, 0);
        assert.equal(f.controls.model, 0);
        assert.equal(f.controls.intents, 0);
        assert.equal(f.controls.chat, 0);
        assert.match(f.replies[0].content!, /Only editors/);
    }
    for (const permission of [P.ManageMessages, P.Administrator]) {
        const f = fixture();
        f.member.roles.cache.clear();
        f.member.permissions.add(permission);
        await f.send();
        assert.equal(f.forumPosts.length, 1);
    }
});

test("inaccessible forums, private threads, NSFW sources and mismatched restricted readers fail before a history read", async () => {
    const restricted = { type: 0, id: gid, allow: new PermissionsBitField(), deny: new PermissionsBitField(P.ViewChannel) };
    for (const condition of ["private", "nsfw", "denied", "mismatch"]) {
        const f = fixture();
        if (condition === "private") f.source.type = ChannelType.PrivateThread;
        if (condition === "denied") f.controls.noForumAccess = true;
        if (condition === "nsfw") f.source.nsfw = true;
        if (condition === "mismatch") f.source.permissionOverwrites.cache.set(gid, restricted);
        await f.send();
        assert.equal(f.controls.history, 0, condition);
        assert.equal(f.forumPosts.length, 0);
        assert.equal(f.replies.length, 1);
    }
    const same = fixture();
    same.source.permissionOverwrites.cache.set(gid, restricted);
    same.forum.permissionOverwrites.cache.set(gid, restricted);
    await same.send();
    assert.equal(same.forumPosts.length, 1);
});

test("a role change, turned-off feature, edited discussion or withdrawn request stops a draft in progress", async () => {
    for (const condition of ["loseRole", "disable", "changed", "withdrawn"] as const) {
        const f = fixture();
        f.controls[condition] = true;
        await f.send();
        assert.equal(f.controls.model, 1, condition);
        assert.equal(f.forumPosts.length, 0, condition);
        assert.equal(f.edits.length, 1);
        assert.doesNotMatch(f.edits[0], /Draft created/);
        assert.equal(f.saves(), 0);
    }
});

test("simultaneous requests, a later reply and a closed thread all lead to the same post, without redrafting", async () => {
    const f = fixture();
    await Promise.all([f.send(), f.send({ id: id(102) })]);
    await f.send({ reference: { messageId: id(31) } });
    f.thread.archived = true;
    await f.send();
    assert.equal(f.controls.init, 1);
    assert.equal(f.controls.model, 1);
    assert.equal(f.controls.intents, 4);
    assert.equal(f.edits.filter(edit => edit.includes("Already submitted")).length, 3);
    assert.equal(f.forumPosts.length, 1);
    assert.equal(f.saves(), 1);
    forgetConversationThread(f.holder, f.thread.id);
    assert.deepEqual(f.state.getConfig(BotStateConfigs.CONVERSATION_THREADS), {});
});

test("lost access to an existing thread cannot create a duplicate. Confirmed deletion permits replacement", async () => {
    const f = fixture();
    f.state.setConfig(BotStateConfigs.CONVERSATION_THREADS, { [`${cid}/${id(32)}`]: id(99) });
    f.controls.lookupError = RESTJSONErrorCodes.MissingAccess;
    await f.send();
    assert.equal(f.forumPosts.length, 0);
    assert.equal(f.controls.model, 0);
    assert.match(f.edits[0], /check the existing/);
    f.controls.lookupError = RESTJSONErrorCodes.UnknownChannel;
    await f.send();
    assert.equal(f.forumPosts.length, 1);
});

test("an interruption after forum creation leaves a receipt and a retry finishes in the same thread", async () => {
    const f = fixture();
    f.controls.failInit = true;
    await f.send();
    assert.ok(f.edits[0].includes(f.thread.url));
    assert.match(f.edits[0], /interrupted/);
    f.controls.failInit = false;
    await f.send();
    assert.equal(f.forumPosts.length, 1);
    assert.equal(f.controls.init, 2);
    assert.equal(f.draftRecords.length, 1);
});

test("the file picker allows only known bot starter uploads and preserves the actual uploader", async () => {
    const files = new Collection([["image", { id: "image", name: "image.png" }], ["other", { id: "other", name: "unrelated.png" }]]);
    const bot = { id: botId, username: "bot", displayAvatarURL: () => "" };
    const message = { author: bot, id: id(500), messageSnapshots: new Collection(), content: "", attachments: files };
    const channel = { id: message.id, messages: {
        fetch: async ({ before }: { before?: string }) => before ? new Collection() : new Collection([
            [id(501), { ...message, id: id(501) }], [message.id, message],
        ]),
    } } as unknown as TextThreadChannel;
    const uploader = { type: AuthorType.DiscordDeleted as const, id: id(200), username: "Designer" };
    assert.deepEqual(await getAllAttachments(channel, botId), []);
    const result = await getAllAttachments(channel, botId, new Map([["image.png", uploader]]));
    assert.equal(result.length, 1);
    assert.equal(result[0].name, "image.png");
    assert.deepEqual(result[0].author, uploader);
});
