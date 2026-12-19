import "../testing/nativeStubs.js";
import assert from "node:assert/strict";
import test from "node:test";
import { ChannelType, MessageFlags, PermissionsBitField, PermissionFlagsBits as P, type Message,
    type ButtonInteraction, type MessageReplyOptions, type InteractionReplyOptions } from "discord.js";
import { fakeGuild } from "../testing/FakeGuild.js";
import { GuildConfigs } from "../config/GuildConfigs.js";
import { SubmissionConfigs as C } from "../submissions/SubmissionConfigs.js";
import { SubmissionStatus } from "../submissions/SubmissionStatus.js";
import { ConfigManager } from "../config/ConfigManager.js";
import { WorkQueue } from "../utils/WorkQueue.js";
import type { GuildEventServices } from "../guild/GuildEvents.js";
import { listJobs } from "./Jobs.js";

const { GuildEvents } = await import("../guild/GuildEvents.js");
const { getButtons } = await import("../components/buttons/index.js");
const { splitCustomId } = await import("../components/CustomIds.js");
const { StaffToolButton } = await import("./Assistant.js");

const id = (i: number) => String(1500000000000000000n + BigInt(i));
const guildId = id(1), actor = id(2), bot = id(3), room = id(4), thread = id(5), forum = id(6), second = id(7);
const archive = id(8), archivedPost = id(9);
const ping = `<@${bot}> `;
const tag = `<#${thread}>`;

type Reply = { content?: string; components?: { toJSON(): { components: { custom_id?: string }[] } }[]; allowedMentions?: unknown };
const control = (reply: Reply, index = 0) => reply.components![0].toJSON().components[index].custom_id!;

function fixture(here = room) {
    const holder = fakeGuild(["staffAssistant", "panel", "reviewBoard", "editorAssignments"], guildId);
    holder.getConfigManager().setConfig(GuildConfigs.EDITOR_ROLE_IDS, ["editors"]);
    holder.getConfigManager().setConfig(GuildConfigs.SUBMISSION_CHANNEL_ID, forum);
    const config = new ConfigManager("never-written-staff.json");
    config.setConfig(C.NAME, "Private sorter notes");
    config.setConfig(C.STATUS, SubmissionStatus.NEED_ENDORSEMENT);
    config.setConfig(C.POST, { forumId: archive, threadId: archivedPost, threadURL: "https://example.org/archive", continuingMessageIds: [], uploadMessageId: "" });
    const member = {
        id: actor, user: { id: actor, bot: false, username: "editor", displayAvatarURL: () => "https://example.invalid" },
        roles: { cache: new Set(["editors"]) }, displayName: "Editor", permissions: new PermissionsBitField(),
    };
    const other = { ...member, id: second, user: { ...member.user, id: second } };
    const me = { id: bot, roles: {} };
    const client = { user: me };
    const state = {
        input: null as Message<true> | null, edit: id(11), allowed: true, active: true, swapped: false,
        calls: 0, chat: 0, spam: 0, changed: 0, published: 0, retracted: 0, failMember: false,
    };
    const notifications: unknown[] = [], assignments: unknown[] = [];
    const entries = new Map<string, { data: unknown; expiresAt: number }>();
    const store = {
        getEntry: (key: string) => entries.get(key), removeEntry: (key: string) => entries.delete(key),
        addEntry: (key: string, data: unknown, duration: number) => entries.set(key, { data, expiresAt: Date.now() + duration }),
    };
    const permissions = new PermissionsBitField(P.ViewChannel | P.ReadMessageHistory | P.SendMessages | P.SendMessagesInThreads);
    const channel = (key: string) => ({
        guildId, id: key, name: "Secret", url: `https://discord.com/channels/${guildId}/${key}`,
        isThread: () => [thread, archivedPost].includes(key),
        type: [thread, archivedPost].includes(key) ? ChannelType.PublicThread : ChannelType.GuildText,
        parentId: key === thread ? forum : key === archivedPost ? archive : null,
        permissionsFor: () => (key === thread && !state.allowed ? new PermissionsBitField() : permissions),
        messages: { fetch: async (opts: { message?: string }) => opts.message === state.input?.id ? state.input : null },
        send: async (payload: unknown) => { notifications.push({ key, payload }); return { url: "https://example.org/receipt" }; },
    });
    const guild = {
        id: guildId, name: "Test server",
        channels: { fetch: async (key: string) => [thread, room, forum, archivedPost, archive].includes(key) ? channel(key) : null },
        members: { me, fetch: async ({ user }: { user: string }) => !state.failMember && user === actor ? member : user === second ? other : null },
    };
    const queue = new WorkQueue();
    const submission = {
        getId: () => thread, getGuildHolder: () => holder, getConfigManager: () => config, getSubmissionChannel: async () => channel(thread),
        getRevisionsManager: () => ({
            getCurrentRevision: () => ({ id: state.edit }),
            getRevisionById: async () => ({ timestamp: 1000, records: { description: "Original design" }, styles: {} }),
        }),
        areEndorsersRequired: () => false, isPublishable: () => true,
        statusUpdated: async () => { state.changed++; }, save: async () => { state.changed++; },
        publish: async () => { state.published++; }, retract: async () => { state.retracted++; config.setConfig(C.STATUS, SubmissionStatus.RETRACTED); },
        run: queue.run.bind(queue),
    };
    Object.assign(holder, {
        getGuild: () => guild, getBot: () => ({ client, models: { client: () => null }, getTempDataStore: () => store }),
        getSubmissionsChannelId: () => forum,
        getSubmissionsManager: () => ({ getSubmission: async (key: string) => {
            state.calls++;
            return key === thread && state.active ? submission : null;
        } }),
        getRepositoryManager: () => ({ getIndexManager: () => ({
            getArchiveChannelIds: () => [archive], getSubmissionIDByPostID: async () => thread,
        }) }),
        getEditorRotation: () => ({
            candidates: async () => [{ id: second }],
            change: async (_submission: unknown, request: unknown) => { assignments.push(request); return "Assigned."; },
        }),
    });
    const events = new GuildEvents(holder, {
        antiSpam: { handleMessage: async () => { state.spam++; return false; } }, chat: { handleMessage: async () => { state.chat++; } },
        autoLookup: { handleMessageReferences: async () => {} }, thanks: { handleThanks: async () => {} },
    } as unknown as GuildEventServices);
    const publicMessages: Reply[] = [], answers: Reply[] = [];
    const button = new StaffToolButton();
    const request = async (input: string) => {
        const message = {
            client, guild, guildId, author: member.user, member, channel: channel(here), channelId: here, inGuild: () => true,
            content: ping + input, id: id(30 + publicMessages.length),
            reply: async (message: MessageReplyOptions) => { publicMessages.push(message as Reply); return { id: id(90) }; },
        } as unknown as Message<true>;
        state.input = message;
        await events.handleMessage(message);
        return publicMessages.length ? control(publicMessages.at(-1)!) : "";
    };
    const click = async (customId: string, by = actor, override?: string) => {
        const { id: route, args } = splitCustomId(customId);
        assert.equal(route, button.getID());
        const open = args[0].startsWith("open:");
        const interaction = {
            guildId, member, channel: channel(here), channelId: here, user: { ...member.user, id: by },
            inGuild: () => true, inCachedGuild: () => true, isButton: () => true, memberPermissions: member.permissions,
            message: { id: override ?? id(open ? 90 : 91), flags: { has: (flag: number) => !open && flag === MessageFlags.Ephemeral } },
            deferred: false, replied: false,
            deferReply: async ({ flags }: { flags: MessageFlags }) => {
                assert.equal(flags, MessageFlags.Ephemeral);
                assert.equal(interaction.deferred, false);
                interaction.deferred = true;
            },
            deferUpdate: async () => { interaction.deferred = true; },
            reply: async (reply: InteractionReplyOptions) => { assert.equal(reply.flags, MessageFlags.Ephemeral); answers.push(reply as Reply); },
            followUp: async (reply: InteractionReplyOptions) => { assert.equal(reply.flags, MessageFlags.Ephemeral); answers.push(reply as Reply); },
            editReply: async (reply: Reply | string) => {
                assert.ok(interaction.deferred);
                answers.push(typeof reply === "string" ? { content: reply } : reply);
                return { id: id(91) };
            },
        };
        await button.execute(holder, interaction as unknown as ButtonInteraction, args[0]);
        return answers.at(-1)!;
    };
    return { holder, config, guild, member, state, permissions, publicMessages, answers, entries, request, click, notifications, assignments };
}

test("staff mention dispatch works from an ordinary channel, the submission itself and its archive post. Only the requester sees the response", async () => {
    assert.ok(getButtons().some(item => item.getID() === "staff-tool"));
    for (const origin of [room, thread, archivedPost]) {
        const f = fixture(origin);
        const key = await f.request(origin === room ? `status ${tag}` : "status");
        assert.equal(f.state.spam, 1);
        assert.equal(f.state.chat, 0);
        assert.equal(f.state.calls, 0);
        assert.doesNotMatch(JSON.stringify(f.publicMessages), /Private sorter|Secret|status/);
        assert.match((await f.click(key, second)).content!, /belongs/);
        assert.match((await f.click(key)).content!, /Private sorter/);
        assert.match((await f.click(key)).content!, /expired/);
        assert.equal(f.notifications.length, 0);
    }
});

test("private confirmation is bound to the requester, public prompt, private panel and exact request. A double click runs once", async () => {
    const f = fixture();
    const key = await f.request(`hold ${tag} because the notes need work`);
    assert.match((await f.click(key, actor, id(55))).content!, /expired/);
    const panel = await f.click(key);
    assert.match(panel.content!, /Place on hold/);
    assert.match(panel.content!, /notes need work/);
    assert.equal(f.config.getConfig(C.ON_HOLD), false);
    const confirm = control(panel);
    await f.click(confirm, second);
    await f.click(confirm, actor, id(33));
    assert.equal(f.state.changed, 0);
    await Promise.all([f.click(confirm), f.click(confirm)]);
    assert.equal(f.state.changed, 1);
    assert.ok(f.config.getConfig(C.ON_HOLD));
    assert.equal(f.config.getConfig(C.HOLD_REASON), "the notes need work");
    assert.equal(listJobs(f.holder).length, 0);
    assert.equal(f.entries.size, 0);
});

test("a changed assignment, draft, setting, command, role, forum access or feature switch invalidates a confirmation", async () => {
    for (const cause of ["assignment", "draft", "title", "request", "role", "target", "removed", "disabled", "cancel", "expired"]) {
        const f = fixture();
        const panel = await f.click(await f.request(`lock ${tag}`));
        const confirm = control(panel);
        if (cause === "assignment") f.config.setConfig(C.ASSIGNED_EDITOR, second);
        if (cause === "draft") f.state.edit = id(45);
        if (cause === "title") f.config.setConfig(C.NAME, "New name");
        if (cause === "request") f.state.input = null;
        if (cause === "role") f.member.roles.cache.clear();
        if (cause === "target") f.state.allowed = false;
        if (cause === "removed") f.state.active = false;
        if (cause === "disabled") f.holder.getConfigManager().setConfig(GuildConfigs.BOT_FEATURES, []);
        if (cause === "cancel") await f.click(control(panel, 1));
        if (cause === "expired") for (const entry of f.entries.values()) Object.assign(entry.data as object, { expires: 1 });
        await f.click(confirm);
        assert.equal(f.state.changed, 0, cause);
        assert.equal(f.config.getConfig(C.IS_LOCKED), false, cause);
    }
});

test("assignments name the chosen editor before confirmation and use the existing rotation with the assignment and draft stamp", async () => {
    const f = fixture();
    const panel = await f.click(await f.request(`assign ${tag} to the next available editor`));
    assert.match(panel.content!, new RegExp(second));
    assert.equal(f.assignments.length, 0);
    await f.click(control(panel));
    assert.deepEqual(f.assignments, [{ action: "assign", target: second, by: actor, expected: "none:0", expectedDraft: id(11), note: undefined, manage: false }]);
    f.config.setConfig(C.ASSIGNED_EDITOR, second);
    const denied = await f.click(await f.request(`release ${tag}`));
    assert.match(denied.content!, /moderator/);
    assert.equal(f.assignments.length, 1);
});

test("server-wide management permission cannot override a denied target permission. Unprivileged members continue to normal chat", async () => {
    const f = fixture();
    f.member.roles.cache.clear();
    await f.request(`status ${tag}`);
    assert.equal(f.publicMessages.length, 0);
    assert.equal(f.state.chat, 1);
    f.member.permissions.add(P.ManageMessages);
    const denied = await f.click(await f.request(`hold ${tag}`));
    assert.match(denied.content!, /staff access/);
    f.permissions.add(P.ManageMessages);
    const allowed = await f.click(await f.request(`hold ${tag}`));
    assert.match(allowed.content!, /Place on hold/);
    const settings = await f.click(await f.request("settings"));
    assert.match(settings.content!, /administrator/);
    assert.equal(f.state.changed, 0);
});

test("a cross-channel publish posts exactly one receipt in the target. A multi-entry retraction cannot start", async () => {
    const f = fixture();
    const panel = await f.click(await f.request(`publish ${tag} silently`));
    assert.equal(f.notifications.length, 0);
    await f.click(control(panel));
    assert.equal(f.state.published, 1);
    assert.equal(f.notifications.length, 1);
    assert.equal((f.notifications[0] as {key: string}).key, thread);
    f.config.setConfig(C.STATUS, SubmissionStatus.ACCEPTED);
    const denied = await f.click(await f.request(`retract ${tag} and <#${second}>`));
    assert.match(denied.content!, /single submission/);
    assert.equal(f.state.retracted, 0);
    const retraction = await f.click(await f.request(`retract ${tag} reason: Missing part`));
    assert.match(retraction.content!, /ten minutes/);
    await f.click(control(retraction));
    assert.equal(f.state.retracted, 1);
    assert.equal(f.config.getConfig(C.RETRACTION_REASON), "Missing part");
});

test("the private source view checks every channel in a combined draft and identifies cited messages", async () => {
    const f = fixture();
    f.config.setConfig(C.CONVERSATION, {
        requestedBy: actor, requestId: id(900), channelId: room, messageChannels: { [id(101)]: archivedPost, [id(102)]: id(111) },
        messages: [id(100), id(101), id(102)], evidence: [id(101)], candidates: [], contributors: [], uploads: [],
    });
    const result = await f.click(await f.request(`sources ${tag}`));
    assert.ok(result.content!.includes(`/${room}/${id(100)}`));
    assert.ok(result.content!.includes(`/${archivedPost}/${id(101)}`));
    assert.match(result.content!, /cited by draft/);
    assert.match(result.content!, /Source unavailable/);
    assert.ok(!result.content!.includes(id(111)));
});
