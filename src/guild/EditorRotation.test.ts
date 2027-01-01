import { screenText } from "../testing/ScreenText.js";
import "../testing/nativeStubs.js";
import assert from "node:assert/strict";
import test from "node:test";
import type { AnySelectMenuInteraction, ChatInputCommandInteraction } from "discord.js";
import { ChannelType, MessageFlags, PermissionFlagsBits as P, PermissionsBitField, RESTJSONErrorCodes } from "discord.js";
import { ConfigManager } from "../config/ConfigManager.js";
import { GuildConfigs } from "../config/GuildConfigs.js";
import { BotStateConfigs } from "../features/BotState.js";
import { fakeGuild } from "../testing/FakeGuild.js";
import { AuthorType } from "../submissions/Author.js";
import { SubmissionStatus } from "../submissions/SubmissionStatus.js";
import type { Submission } from "../submissions/Submission.js";
import { WorkQueue } from "../utils/WorkQueue.js";

const { SubmissionConfigs } = await import("../submissions/SubmissionConfigs.js");
const { EditorRotation } = await import("./EditorRotation.js");
const { ReviewCommand } = await import("../commands/ReviewCommand.js");
const { EditorButton, EditorMenu } = await import("../review/AssignmentControls.js");
const { QueueClaimMenu, claimControls, workloads } = await import("../review/QueueClaims.js");
const { collectRows } = await import("../review/BoardRows.js");
const { BoardAssignButton, BoardSelectReview, BoardSelectEditor } = await import("../review/BoardAssignment.js");
const { claimButton, ReviewQueueButton } = await import("../review/ReviewQueue.js");

function fixture() {
    const holder = fakeGuild(["panel", "reviewBoard", "editorAssignments"]);
    const config = holder.getConfigManager();
    config.setConfig(GuildConfigs.EDITOR_ROLE_IDS, ["editors", "staff"]);
    config.setConfig(GuildConfigs.EDITOR_ROTATION_ENABLED, true);
    const rotation = new EditorRotation(holder);
    const people = ["a", "b", "author", "owner", "bot", "dnc", "inaccessible"];
    const members = new Map(people.map(id => [id, {
        id, displayName: id, user: { bot: id === "bot" }, roles: { cache: new Set(["editors"]) },
    }]));
    const roles = new Map([
        ["editors", { members }],
        ["staff", { members: new Map([["a", members.get("a")!]]) }],
    ]);
    const sent: string[] = [];
    const submissions = new Map<string, Submission>();
    const manager = {
        cachedSubmission: (id: string) => submissions.get(id),
        getSubmission: async (id: string) => submissions.get(id),
        getSubmissionsList: async () => [...submissions.keys()],
    };
    Object.assign(holder, {
        getGuild: () => ({ roles: { cache: roles }, members: { fetch: async (id: string) => members.get(id) } }),
        getGuildFolder: () => ".",
        getRepositoryManager: () => ({ getChannelReferences: async () => [{ id: "sorters", code: "IS" }] }),
        getSubmissionsManager: () => manager,
        getUserSubscriptionManager: () => ({ getSubscribersForChannel: async () => ["b"] }),
        getUserManager: () => ({ getUserData: async (id: string) => ({ doNotContact: id === "dnc" }) }),
        getBot: () => ({ client: { users: { fetch: async (id: string) => ({ send: async () => sent.push(id) }) } } }),
        getEditorRotation: () => rotation,
    });
    function review(id: string) {
        const fields = new ConfigManager("unused.json");
        fields.setConfig(SubmissionConfigs.AUTHORS, [{ type: AuthorType.DiscordExternal, username: "author", id: "author", iconURL: "" }]);
        fields.setConfig(SubmissionConfigs.STATUS, SubmissionStatus.NEED_ENDORSEMENT);
        fields.setConfig(SubmissionConfigs.ARCHIVE_CHANNEL_ID, "sorters");
        fields.setConfig(SubmissionConfigs.TAGS, []);
        fields.setConfig(SubmissionConfigs.ATTACHMENTS, []);
        fields.setConfig(SubmissionConfigs.IMAGES, []);
        fields.setConfig(SubmissionConfigs.NAME, `Review ${id}`);
        const revision = { id: "150000000000000040", timestamp: Date.now() - 8 * 86400_000 };
        const channel = {
            ownerId: "owner", permissionsFor: (member: { id: string }) => ({ has: () => member.id !== "inaccessible" }),
        };
        const queue = new WorkQueue();
        const submission = {
            getId: () => id, getConfigManager: () => fields, getGuildHolder: () => holder,
            getSubmissionChannel: async () => channel, save: async () => {},
            getRevisionsManager: () => ({ getCurrentRevision: () => revision, getRevisionById: async () => revision }),
            areEndorsersRequired: () => true, getRequiredEndorsementsCount: () => 1,
            run: queue.run.bind(queue),
        } as unknown as Submission;
        submissions.set(id, submission);
        return { submission, fields, revision, owner: () => fields.getConfig(SubmissionConfigs.ASSIGNED_EDITOR) };
    }
    return { holder, config, rotation, members, review, sent };
}

const auto = { action: "automatic", by: "bot" } as const;

function boardFixture() {
    const { holder, config, review, members } = fixture();
    const [room, first, page, forum, thread, author, candidate] = Array.from({ length: 7 }, (_, i) => String(1500000000000000000n + BigInt(i)));
    const item = review(thread);
    item.fields.setConfig(SubmissionConfigs.AUTHORS, [{ type: AuthorType.DiscordExternal, username: "Alex", id: author, iconURL: "" }]);
    config.setConfig(GuildConfigs.REVIEW_BOARD_CHANNEL_ID, room);
    config.setConfig(GuildConfigs.REVIEW_BOARD_MESSAGE_ID, first);
    config.setConfig(GuildConfigs.REVIEW_BOARD_PAGES, { channel: room, board: first, ids: [page] });
    const user = (id: string) => ({ id, displayName: id === author ? "Alex" : "Sam", user: { id, bot: false },
        roles: { cache: new Set(["editors"]) }, permissions: new PermissionsBitField() });
    const member = user(author);
    members.clear();
    members.set(author, member);
    members.set(candidate, user(candidate));
    const access = new PermissionsBitField(P.ViewChannel | P.SendMessagesInThreads | P.ReadMessageHistory);
    const guild = holder.getGuild(), guildId = holder.getGuildId();
    guild.roles.cache.get("staff")!.members.clear();
    Object.assign(guild, {
        members: { me: {}, fetch: async ({ user }: { user: string }) => members.get(user) },
        channels: { fetch: async (id: string) => id === thread ? { id, guildId, parentId: forum, type: ChannelType.PublicThread,
            isThread: () => true, permissionsFor: () => access } : null },
    });
    Object.assign(holder, { getGuild: () => guild, getSubmissionsChannelId: () => forum });
    const click = async (message: string, command?: { stamp: string; value: string }) => {
        let response: unknown;
        const interaction = {
            guildId, member, memberPermissions: member.permissions, channelId: room, user: member.user,
            message: { id: message, flags: { has: (flag: number) => !!command && flag === MessageFlags.Ephemeral } },
            inCachedGuild: () => true, inGuild: () => true, values: [command?.value ?? thread],
            reply: async (r: { flags: number }) => { assert.equal(r.flags, MessageFlags.Ephemeral); response = r; },
            deferReply: async (r: { flags: number }) => { assert.equal(r.flags, MessageFlags.Ephemeral); },
            deferUpdate: async () => { assert.ok(command); },
            editReply: async (r: unknown) => { response = r; },
        } as never;
        if (command) await new BoardSelectEditor().execute(holder, interaction, command.stamp);
        else if (message === first) await new BoardAssignButton().execute(holder, interaction, thread);
        else await new BoardSelectReview().execute(holder, interaction);
        assert.ok(response);
        return JSON.parse(JSON.stringify(response));
    };
    return { first, page, thread, author, candidate, click, item, member, members, holder, access };
}

test("the public board picks a review, privately offers eligible editors and commits a selected editor once", async () => {
    const { first, page, thread, candidate, click, item, members } = boardFixture();
    const pick = await click(first);
    assert.match(screenText(pick), /Review 1500.*\n.*No editor assigned/s);
    const menu = pick.components[0].components[0];
    assert.equal(menu.custom_id, `rb-assign|${thread}/none:0/${item.revision.id}`);
    assert.deepEqual(menu.options.map((o: { value: string }) => o.value), [`assign:${candidate}`]);
    assert.equal((await click(page)).components[0].components[0].custom_id, menu.custom_id);
    assert.equal(item.owner(), "");
    members.delete(candidate);
    assert.match(screenText(await click(first)), /Authors can’t review their own/);
    members.set(candidate, { id: candidate, displayName: "Sam", user: { bot: false }, roles: { cache: new Set(["editors"]) } });
    const command = { stamp: menu.custom_id.split("|")[1], value: menu.options[0].value };
    assert.match((await click(page, command)).content, /Assigned to/);
    assert.equal(item.owner(), candidate);
    assert.match((await click(page, command)).content, /assignment changed/);
    assert.equal(item.fields.getConfig(SubmissionConfigs.EDITOR_HISTORY).length, 1);
    assert.equal((await click(first)).components.length, 0);
});

test("one-click board claims are private, reject stale or ineligible presses and serialize competing clicks", async () => {
    const { first, page, thread, author, candidate, item, holder, members } = boardFixture();
    const row = (await collectRows(holder)).rows[0];
    const control = claimButton(row, true)!.toJSON();
    assert.ok("custom_id" in control);
    const action = control.custom_id.split("|")[1];
    const click = async (actor: string, message: string) => {
        let reply = "";
        const receive = async (payload: { content: string }) => { reply = payload.content; };
        await new ReviewQueueButton().execute(holder, {
            user: { id: actor }, member: members.get(actor), guildId: holder.getGuildId(), inCachedGuild: () => true,
            channelId: holder.getConfigManager().getConfig(GuildConfigs.REVIEW_BOARD_CHANNEL_ID),
            message: { id: message, flags: { has: () => false } },
            deferReply: async (r: { flags: number }) => { assert.equal(r.flags, MessageFlags.Ephemeral); },
            reply: receive, editReply: receive,
        } as never, action);
        return reply;
    };
    assert.match(await click(candidate, thread), /latest review board/);
    assert.match(await click(author, first), /cannot claim/);
    item.revision.id += "1";
    assert.match(await click(candidate, first), /draft or its assignment changed/);
    item.revision.id = row.claim!.revision;
    const second = "1500000000000000098";
    members.set(second, { ...members.get(candidate)!, id: second });
    const responses = await Promise.all([click(candidate, page), click(second, page)]);
    assert.ok(responses.some(text => text.includes("assignment changed")));
    assert.equal(item.owner(), candidate);
    assert.equal(item.fields.getConfig(SubmissionConfigs.EDITOR_HISTORY).length, 1);
});

test("board choices recheck access, draft, author, workload and board page before changing a review", async () => {
    for (const reason of ["role", "access", "draft", "capacity", "author", "retired", "closed"]) {
        const { first, candidate, thread, click, item, member, holder, access } = boardFixture();
        const menu = (await click(first)).components[0].components[0];
        if (reason === "role") member.roles.cache.clear();
        if (reason === "access") access.remove(P.ViewChannel);
        if (reason === "draft") item.revision.id += "0";
        if (reason === "closed") item.fields.setConfig(SubmissionConfigs.STATUS, SubmissionStatus.ACCEPTED);
        if (reason === "capacity") holder.getBotState().setConfig(BotStateConfigs.EDITOR_CAPACITY, { [candidate]: 0 });
        const answer = reason === "retired" ? await click(thread)
            : await click(first, { stamp: menu.custom_id.split("|")[1], value: reason === "author" ? "claim" : menu.options[0].value });
        assert.match(answer.content, /no longer available|draft changed|unavailable|cannot claim/);
        assert.equal(item.owner(), "");
    }
});

test("automatic picks wait for a reviewable submission and skip those already ready to publish", async () => {
    const { rotation, review, sent } = fixture();
    const item = review("1");
    for (const status of [SubmissionStatus.NEW, SubmissionStatus.WAITING]) {
        item.fields.setConfig(SubmissionConfigs.STATUS, status);
        await rotation.change(item.submission, auto);
    }
    assert.equal(item.owner(), "");
    assert.deepEqual(sent, []);
    item.fields.setConfig(SubmissionConfigs.STATUS, SubmissionStatus.NEED_ENDORSEMENT);
    await rotation.change(item.submission, auto);
    assert.equal(item.owner(), "b");
});

test("two simultaneous reviews respect workload, subscriptions, duplicate roles, capacity, authorship and access", async () => {
    const { holder, rotation, review, sent } = fixture();
    holder.getBotState().setConfig(BotStateConfigs.EDITOR_CAPACITY, { a: 1, b: 1 });
    const first = review("1"), second = review("2"), third = review("3");
    await Promise.all([first, second, third].map(row => rotation.change(row.submission, auto)));
    assert.deepEqual([first.owner(), second.owner(), third.owner()], ["b", "a", ""]);
    assert.deepEqual(sent, ["b", "a"]);
    await rotation.change(first.submission, auto);
    assert.equal(sent.length, 2);
    first.fields.setConfig(SubmissionConfigs.STATUS, SubmissionStatus.ACCEPTED);
    await rotation.change(first.submission, { action: "closed", by: "bot" });
    await rotation.change(third.submission, auto);
    assert.equal(first.owner(), "");
    assert.equal(third.owner(), "b");
    assert.equal(first.fields.getConfig(SubmissionConfigs.EDITOR_HISTORY).at(-1)?.action, "closed");
});

test("an editor can voluntarily claim while paused, and concurrent claimants cannot steal that assignment", async () => {
    const { holder, config, rotation, review, sent } = fixture();
    config.setConfig(GuildConfigs.EDITOR_ROTATION_ENABLED, false);
    holder.getBotState().setConfig(BotStateConfigs.EDITOR_CAPACITY, { a: 0, b: 0 });
    const item = review("1");
    await rotation.change(item.submission, auto);
    assert.equal(item.owner(), "");
    await Promise.all(["a", "b"].map(by => rotation.change(item.submission, { by, action: "claim", manage: false })));
    assert.equal(item.owner(), "a");
    assert.equal(sent.length, 0);
    const failure = await rotation.change(item.submission, { by: "b", action: "release", manage: false });
    assert.match(failure, /Only its editor/);
    assert.equal(item.owner(), "a");
    await rotation.change(item.submission, { by: "a", action: "handoff", manage: false });
    assert.equal(item.owner(), "a");
    await rotation.change(item.submission, { by: "a", action: "release", manage: false });
    config.setConfig(GuildConfigs.EDITOR_ROTATION_ENABLED, true);
    holder.getBotState().setConfig(BotStateConfigs.EDITOR_CAPACITY, {});
    await rotation.change(item.submission, auto);
    assert.equal(item.owner(), "");
    assert.match(await rotation.change(item.submission, { by: "a", action: "claim", expected: "none:0", manage: false }), /assignment changed/);
});

test("handoffs validate eligibility, save a staff note, notify once, and recover after role loss", async () => {
    const { rotation, members, review, sent } = fixture();
    const item = review("1");
    await rotation.change(item.submission, { action: "claim", by: "a", manage: false });
    for (const target of ["bot", "owner", "dnc", "author", "inaccessible", "unknown"]) {
        await rotation.change(item.submission, { action: "assign", target, by: "a", manage: false });
        assert.equal(item.owner(), "a");
    }
    await rotation.change(item.submission, { action: "handoff", by: "a", manage: false, note: "Check overflow." });
    assert.equal(item.owner(), "b");
    assert.equal(item.fields.getConfig(SubmissionConfigs.EDITOR_HISTORY).at(-1)?.note, "Check overflow.");
    members.delete("b");
    await rotation.reconcile("b");
    assert.equal(item.owner(), "a");
    assert.deepEqual(sent, ["b", "a"]);
    item.fields.setConfig(SubmissionConfigs.STATUS, SubmissionStatus.REJECTED);
    assert.match(await rotation.change(item.submission, { action: "release", by: "a", manage: false }), /no longer open/);
});

test("the menu shows real capacity, fits Discord and stale actions stop after the feature is disabled", async () => {
    const { rotation, review, holder, config } = fixture();
    const item = review("1");
    const channel = (await item.submission.getSubmissionChannel(true))!;
    const choices = await rotation.candidates(item.submission, channel);
    assert.deepEqual(choices.map(person => person.id), ["b", "a"]);
    const many = Array.from({ length: 40 }, (_, i) => ({ ...choices[0], id: String(i) }));
    const menu = new EditorMenu().getBuilder("none:0", "", many, true).toJSON();
    assert.equal(menu.options.length, 25);
    assert.equal(menu.options[0].value, "claim");
    const command = new ReviewCommand();
    assert.match(JSON.stringify(command.getBuilder(holder).toJSON()), /assigned to me/);
    config.setConfig(GuildConfigs.BOT_FEATURES, ["reviewBoard"]);
    assert.doesNotMatch(JSON.stringify(command.getBuilder(holder).toJSON()), /assigned to me/);
    assert.match(await rotation.change(item.submission, { action: "claim", by: "a", manage: false }), /turned off/);
    assert.equal(item.owner(), "");
});

test("a private queue offers only volunteer work and rechecks drafts, access and assignment history on selection", async () => {
    const { holder, review, members, rotation, sent } = fixture();
    const first = review("150000000000000001"), second = review("150000000000000002");
    const third = review("150000000000000003");
    const { rows, authors } = await collectRows(holder);
    const responder = (user: string) => ({
        user: { id: user }, member: members.get(user), inCachedGuild: () => true, inGuild: () => true,
        memberPermissions: { has: () => false },
    });
    const controls = (id: string) => claimControls(holder, responder(id) as unknown as ChatInputCommandInteraction, rows, authors, Date.now());
    assert.equal(controls("author").length, 0);
    assert.equal(controls("owner").length, 0);
    const options = controls("a")[0].components[0].toJSON().options;
    assert.equal(options.length, 3);
    assert.match(options[0].label, /^IS · Review/);
    assert.match(options[0].description!, /Stuck/);
    const menu = new QueueClaimMenu();
    const replies: string[] = [];
    function action(id: string, pos: number) {
        return menu.execute(holder, {
            ...responder(id), values: [options[pos].value], deferUpdate: async () => {},
            editReply: async (message: { content: string }) => replies.push(message.content),
        } as unknown as AnySelectMenuInteraction);
    }
    first.revision.id = "150000000000000041";
    await action("a", 0);
    assert.match(replies.at(-1)!, /draft or its assignment changed/);
    assert.equal(first.owner(), "");
    await action("inaccessible", 1);
    assert.equal(second.owner(), "");
    await Promise.all([action("a", 1), action("b", 1)]);
    assert.equal(second.owner(), "a");
    assert.equal(second.fields.getConfig(SubmissionConfigs.EDITOR_HISTORY).length, 1);
    await rotation.change(second.submission, { action: "release", by: "a", manage: false });
    await action("b", 1);
    assert.equal(second.owner(), "");
    third.fields.setConfig(SubmissionConfigs.STATUS, SubmissionStatus.ACCEPTED);
    await action("b", 2);
    assert.equal(third.owner(), "");
    assert.deepEqual(sent, []);
});

test("an editor's menu expires after a draft edit, including a change while choosing the next reviewer", async () => {
    const { holder, review, members, rotation, sent } = fixture();
    const item = review("150000000000000001");
    await rotation.change(item.submission, { action: "claim", by: "a", manage: false });
    let stamp = "", reply = "";
    const control = new EditorMenu();
    const caller = {
        channelId: item.submission.getId(), member: members.get("a"), user: { id: "a" },
        inCachedGuild: () => true, inGuild: () => true, memberPermissions: { has: () => false },
        deferReply: async () => {}, deferUpdate: async () => {},
    };
    await new EditorButton().execute(holder, {
        ...caller, editReply: async (message: { components: { components: { toJSON(): { custom_id: string; options: { value: string }[] } }[] }[] }) => {
            const data = message.components[0].components[0].toJSON();
            assert.ok(data.options.some(option => option.value === "handoff:b"));
            stamp = data.custom_id.split("|")[1];
        },
    } as unknown as import("discord.js").ButtonInteraction);
    assert.equal(stamp, `a:1/${item.revision.id}`);
    item.revision.id = "150000000000000042";
    const click = (value: string) => control.execute(holder, {
        ...caller, values: ["handoff:b"], editReply: async (message: { content: string }) => { reply = message.content; },
    } as unknown as AnySelectMenuInteraction, value);
    await click(stamp);
    assert.match(reply, /draft changed/);
    const candidates = rotation.candidates.bind(rotation);
    rotation.candidates = async (submission, channel) => {
        const choices = await candidates(submission, channel);
        item.revision.id = "150000000000000043";
        return choices;
    };
    reply = "";
    await click(`a:1/${item.revision.id}`);
    assert.match(reply, /draft changed/);
    assert.equal(item.owner(), "a");
    assert.deepEqual(sent, []);
    rotation.candidates = candidates;
    await click(`a:1/${item.revision.id}`);
    assert.equal(item.owner(), "b");
    assert.equal(item.fields.getConfig(SubmissionConfigs.EDITOR_HISTORY).at(-1)?.action, "handoff");
    assert.deepEqual(sent, ["b"]);
});

test("team workload distinguishes open, changed, waiting and stuck work without counting roles twice", async () => {
    const { holder, review, rotation } = fixture();
    const first = review("150000000000000001"), second = review("150000000000000002");
    const third = review("150000000000000003");
    for (const item of [first, second, third]) item.fields.setConfig(SubmissionConfigs.ASSIGNED_EDITOR, "a");
    first.fields.setConfig(SubmissionConfigs.LAST_LOOKED, { a: { at: Date.now(), revisionId: "previous" } });
    second.fields.setConfig(SubmissionConfigs.IMAGES, null);
    third.fields.setConfig(SubmissionConfigs.STATUS, SubmissionStatus.REJECTED);
    const { rows } = await collectRows(holder);
    const roster = await rotation.roster();
    assert.equal(roster.has("bot"), false);
    const loads = workloads([...roster.keys()], rows, { a: 3, b: 0 }, Date.now());
    assert.equal(loads.filter(load => load.id === "a").length, 1);
    assert.deepEqual(loads[0], { id: "a", limit: 3, open: 2, waiting: 1, changed: 1, unseen: 0, stuck: 1 });
    assert.equal(loads.find(load => load.id === "b")?.limit, 0);
});

test("review lists exclude a missing Discord thread even if its draft remains on disk", async t => {
    const { holder, review } = fixture();
    const deleted = review("150000000000000001");
    const live = review("150000000000000002");
    t.mock.method(deleted.submission, "getSubmissionChannel", async (_dontUnarchive: boolean, reportDeleted: boolean) => {
        if (reportDeleted) throw { code: RESTJSONErrorCodes.UnknownChannel };
        return null;
    });
    assert.deepEqual((await collectRows(holder)).rows.map(row => row.id), [live.submission.getId()]);
});

test("queue pages include all assignments for the selected category, with a private, actionable first page", async () => {
    const { holder, review, members } = fixture();
    for (let i = 0; i < 12; i++) review(String(150000000000000000n + BigInt(i)));
    const replies: unknown[] = [];
    const interaction = {
        member: members.get("a"), user: { id: "a" }, inCachedGuild: () => true, inGuild: () => true, memberPermissions: { has: () => false },
        options: { getSubcommand: () => "queue", getInteger: () => 1, getString: (name: string) => name === "category" ? "is" : "all" },
        deferReply: async () => {}, editReply: async (options: typeof replies[number]) => replies.push(options),
    } as unknown as ChatInputCommandInteraction;
    const command = new ReviewCommand();
    assert.equal(command.usesThreadQueue(interaction), false);
    await command.execute(holder, interaction);
    const page = screenText(replies[0]);
    assert.match(page, /Page 1 of 2/);
    assert.match(page, /IS/);
    assert.match(page, /12 unassigned/);
    assert.equal(page.match(/Claim/g)?.length,7);
    assert.match(page,/Next/);
});
