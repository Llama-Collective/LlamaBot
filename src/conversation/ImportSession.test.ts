import { scriptedAgent } from "../testing/AgentScript.js";
import "../testing/nativeStubs.js";
import { screenText } from "../testing/ScreenText.js";
import test from "node:test";
import assert from "node:assert/strict";
import { ChannelType, Collection, MessageType, PermissionsBitField, PermissionFlagsBits as P, type Message, type ButtonInteraction,
    type GuildForumThreadCreateOptions, type MessageReplyOptions } from "discord.js";
import { fakeGuild } from "../testing/FakeGuild.js";
import { GuildConfigs } from "../config/GuildConfigs.js";
import { ConfigManager } from "../config/ConfigManager.js";
import { BotStateConfigs } from "../features/BotState.js";
import { listJobs } from "../staff/Jobs.js";
import type { GuildEventServices } from "../guild/GuildEvents.js";
import type { ConversationSource } from "../submissions/SubmissionState.js";

const { GuildEvents } = await import("../guild/GuildEvents.js");
const { SubmissionConfigs } = await import("../submissions/SubmissionConfigs.js");
const { ImportButton } = await import("./ImportSession.js");
const { publicPosts } = await import("./ImportHistory.js");
const { Job } = await import("../staff/Jobs.js");

const id = (i: number) => String(1500000000000000000n + BigInt(i));
const guildId = id(1), bot = id(2), editor = id(3), staff = id(4), archive = id(5), forumId = id(6);
const ping = `<@${bot}> `;
const perms = new PermissionsBitField(P.ViewChannel | P.ReadMessageHistory | P.SendMessages | P.SendMessagesInThreads | P.EmbedLinks);
const who = { id: editor, bot: false };
const client = { user: { id: bot } };

function item(i: number, channelId: string, content: string) {
    return {
        id: id(i), guildId, channelId, author: { id: id(10000 + i), bot: false }, content, createdTimestamp: 1_500_000_000_000 + i,
        attachments: new Collection(), messageSnapshots: new Collection(), type: MessageType.Default,
    };
}

function setup(count = 305) {
    const holder = fakeGuild(["staffAssistant", "conversationSubmissions"], guildId);
    holder.getConfigManager().setConfig(GuildConfigs.EDITOR_ROLE_IDS, ["editor"]);
    holder.getBotState().saveConfigOrThrow = async () => {};
    const member = { id: editor, user: who, permissions: new PermissionsBitField(), roles: { cache: new Set(["editor"]) } };
    const roles = { everyone: {} };
    const me = { id: bot, roles: {} };
    const activity = { posts: [] as GuildForumThreadCreateOptions[], sources: [] as ConversationSource[], chat: 0, history: 0,
        denied: false, edited: false, abortAfterPost: false, abortModel: false, dropRole: false, model: 0, intents: [] as string[], answers: [] as unknown[], prompts: [] as string[] };
    const messages = new Map<string, ReturnType<typeof item>>();
    for (let i = 0; i < count; i++) {
        const row = item(100 + i, archive, i % 50 === 0 ? `Title: Device ${i / 50 + 1}\nPrototype` : `Correction ${i} for that design`);
        messages.set(row.id, row);
    }
    const commands = new Map<string, Message<true>>();
    const replies: { id: string; data: MessageReplyOptions }[] = [];
    const channels = new Map<string, unknown>();
    const guild = {
        id: guildId, roles, members: { me, fetch: async ({ user }: { user: string }) => user === editor ? member : null },
        channels: { fetch: async (channelId: string) => channels.get(channelId) },
    };
    const text = (key: string, type = ChannelType.GuildText) => ({
        guild, guildId, id: key, type, name: "Archive " + key, isThread: () => type === ChannelType.PublicThread,
        isTextBased: () => type !== ChannelType.GuildForum, parentId: type === ChannelType.PublicThread ? archive : null,
        permissionsFor: () => activity.denied && key === archive ? new PermissionsBitField() : perms,
        permissionOverwrites: { cache: new Collection() },
        messages: { fetch: async (args: { message?: string; before: string; cache: boolean; limit: number }) => {
            assert.equal(args.cache, false);
            if (args.message) return commands.get(args.message) ?? messages.get(args.message);
            activity.history++;
            const found = [...messages.values()].filter(m => m.channelId === key && BigInt(m.id) < BigInt(args.before))
                .sort((a, b) => BigInt(a.id) > BigInt(b.id) ? -1 : 1).slice(0, args.limit);
            return new Collection(found.map(m => [m.id, m]));
        } },
    });
    const room = text(staff), legacy = text(archive);
    const submissions = new Map<string, unknown>();
    const forum = {
        ...text(forumId, ChannelType.GuildForum), availableTags: [],
        threads: { create: async (options: GuildForumThreadCreateOptions) => {
            activity.posts.push(options);
            const key = id(20000 + activity.posts.length);
            const thread = { ...text(key, ChannelType.PublicThread), ownerId: bot, url: "https://discord.com/channels/" + guildId + "/" + key, parentId: forumId };
            channels.set(key, thread);
            const fields = new ConfigManager("never-written-import.json");
            submissions.set(key, {
                getConfigManager: () => fields, getRevisionsManager: () => ({ getCurrentRevision: () => fields.getConfig(SubmissionConfigs.CONVERSATION) }),
                run: (work: () => Promise<void>) => work(),
                init: async (data: { source: ConversationSource }) => {
                    fields.setConfig(SubmissionConfigs.CONVERSATION, data.source);
                    activity.sources.push(data.source);
                },
            });
            if (activity.abortAfterPost) listJobs(holder).find(job => job.info.kind === "Conversation import")?.stop();
            return thread;
        } },
    };
    channels.set(forumId, forum);
    channels.set(staff, room);
    channels.set(archive, legacy);
    Object.assign(holder, {
        getGuild: () => guild, getSubmissionsChannelId: () => forumId,
        getBot: () => ({ client, models: { client: () => {
            return { model: () => ({
                specificationVersion: "v4", provider: "test", modelId: "clarify", supportedUrls: {},
                doGenerate: async ({ prompt }: { prompt: unknown }) => {
                    const query = JSON.stringify(prompt);
                    let answer;
                    if (query.includes("Identify the current Discord request")) {
                        const operation = query.includes("cancel my import") ? "stop" : query.includes("create all") ? "create" :
                            query.includes("cancel") && query.includes('\\\"cancel\\\"') ? "cancel" :
                            query.includes("An import preview is open") ? "edit" :
                            query.includes("The requested source requires an import preview") ? "preview" : "submit";
                        activity.intents.push(operation);
                        answer = {operation};
                    } else if (query.includes("Draft a Minecraft device submission")) {
                        if (activity.abortModel) listJobs(holder)[0]?.stop();
                        if (activity.dropRole) member.roles.cache.clear();
                        if (activity.edited) messages.get(id(100))!.content = "Changed!";
                        answer = {title: "", sections: [], evidence: []};
                    } else {
                        activity.model++;
                        activity.prompts.push(query);
                        answer = activity.answers.shift() ?? {action:"question",text:"What counts as one submission here?",numbers:[],grouping:"auto"};
                    }
                    return {
                        content: [{ type: "text", text: JSON.stringify(answer) }],
                        warnings: [], finishReason: { unified: "stop", raw: "stop" },
                        usage: { inputTokens: { total: 50, noCache: 50, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 30, text: 30, reasoning: 0 } },
                    };
                },
            }) };
        } } }),
        getSubmissionsManager: () => ({ getSubmission: async (key: string) => submissions.get(key), getOrMakeSubmission: async (key: string) => ({ submission: submissions.get(key) }) }),
        getSchema: () => ({ properties: { description: { type: "string" } } }),
    });
    const events = new GuildEvents(holder, {
        antiSpam: { handleMessage: async () => false }, autoLookup: { handleMessageReferences: async () => {} },
        thanks: { handleThanks: async () => {} }, chat: { handleMessage: async () => { activity.chat++; } },
    } as unknown as GuildEventServices);
    let n = 30000;
    const send = async (body: string, reference?: string, user = editor, channel = room) => {
        const incoming = {
            client, guild, guildId, inGuild: () => true, member, channel, channelId: channel.id, id: id(++n),
            reference: reference ? { messageId: reference, channelId: channel.id } : undefined,
            author: { id: user, bot: false }, content: body, type: MessageType.Default, createdTimestamp: Date.now(),
            reply: async (data: MessageReplyOptions) => {
                const result = { data, id: id(++n), edit: async (args: MessageReplyOptions) => { result.data = args; } };
                replies.push(result);
                return result;
            },
        } as unknown as Message<true>;
        commands.set(incoming.id, incoming);
        await events.handleMessage(incoming);
        return incoming;
    };
    const follow = async (body: string) => send(ping + body, replies.at(-1)!.id);
    const latest = () => screenText(replies.at(-1)!.data);
    const start = () => send(ping + `import <#${archive}> from the beginning`);
    const jobs = () => listJobs(holder);
    return { holder, activity, messages, member, commands, room, legacy, text, channels, start, send, follow, latest, replies, jobs };
}

test("an editor reviews a complete legacy channel across four fetches, clarifies, edits groups and imports only chosen posts", async () => {
    const f = setup();
    await f.start();
    assert.equal(f.activity.posts.length, 0);
    assert.equal(f.activity.history, 4);
    assert.match(f.latest(), /305 messages · 7 groups/);
    assert.match(f.latest(), /Device 1/);
    assert.equal(f.jobs()[0].status, "waiting");
    assert.equal(f.activity.model, 0);
    assert.deepEqual(f.activity.intents, ["preview"]);
    await f.send("create all");
    await f.send("create all", f.replies[0].id, id(101234));
    await f.send("create all", f.replies[0].id);
    await f.send("Should we regroup these?", f.replies[0].id);
    assert.equal(f.activity.model, 0);
    assert.deepEqual(f.activity.intents, ["preview"]);
    assert.equal(f.activity.chat, 0);
    assert.equal(f.activity.posts.length, 0);
    await f.follow("What is a group?");
    assert.match(f.latest(), /What counts as one submission/);
    await f.follow("There's one design per title line");
    await f.follow("next");
    assert.match(f.latest(), /Device 7/);
    await f.follow("only 1, 3, 7");
    await f.follow("merge 1 3");
    await f.follow("rename 1 to Merged device");
    await f.follow("create all");
    assert.match(f.latest(), /2 created/);
    assert.equal(f.activity.posts[0].name, "Merged device");
    assert.equal(f.activity.posts[1].name, "Device 7");
    assert.equal(f.activity.sources[0].messages.length, 100);
    assert.equal(f.activity.sources[0].messages[0], id(100));
    assert.equal(f.activity.sources[0].messages[50], id(200));
    assert.equal(f.activity.sources[1].messages.at(-1), id(404));
    assert.equal(f.messages.size, 305);
    assert.equal(f.replies.length, 1, "changes edit the original preview");
    assert.equal(f.jobs().length, 0);
    for (const reply of f.replies) {
        assert.ok(screenText(reply.data).length <= 4000);
        assert.equal(reply.data.content, undefined);
        assert.deepEqual(reply.data.allowedMentions?.parse, []);
    }
});

test("a far-back reply to a quick request becomes a preview. A full thread can become one draft", async () => {
    const f = setup(251);
    await f.send(ping + "make a submission", id(100), editor, f.legacy);
    assert.match(f.latest(), /251 messages · 1 groups?/);
    assert.equal(f.activity.posts.length, 0);
    await f.send(ping + "create all", undefined, editor, f.legacy);
    assert.equal(f.activity.posts.length, 1);
    assert.equal(f.activity.sources[0].messages.length, 251);
    assert.ok(f.activity.sources[0].evidence.includes(id(350)));
});

test("a stopped import keeps only the in-flight post. A retry reuses it and a complete rerun creates no duplicates", async () => {
    const f = setup(101);
    await f.start();
    f.activity.abortAfterPost = true;
    await f.follow("create all");
    assert.match(f.latest(), /cancelled[\s\S]*1 created/i);
    assert.equal(f.activity.posts.length, 1);
    assert.equal(f.activity.sources.length, 1);
    assert.equal(f.jobs().length, 0);
    f.activity.abortAfterPost = false;
    await f.start();
    await f.follow("create all");
    assert.equal(f.activity.posts.length, 3);
    assert.match(f.latest(), /2 created · 1 reused/);
    await f.start();
    await f.follow("create all");
    assert.equal(f.activity.posts.length, 3);
    assert.match(f.latest(), /0 created · 3 reused/);
    const ledger = f.holder.getBotState().getConfig(BotStateConfigs.CONVERSATION_THREADS);
    assert.doesNotMatch(JSON.stringify(ledger), /Device|Correction/);
});

test("loss of access, changed history, withdrawn commands or cancellation during drafting cannot create a post", async () => {
    for (const cause of ["denied", "edited", "dropRole", "abortModel", "withdrawn", "changed"] as const) {
        const f = setup(151);
        const command = await f.start();
        if (cause === "withdrawn") f.commands.delete(command.id);
        else if (cause === "changed") f.messages.delete(id(120));
        else f.activity[cause] = true;
        await f.follow("create all");
        assert.equal(f.activity.posts.length, 0, cause);
        assert.doesNotMatch(f.latest(), /3 created/);
        if (cause === "denied" || cause === "dropRole") assert.doesNotMatch(f.latest(), /Device 1/);
        if (cause === "abortModel") assert.match(f.latest(), /cancelled/i);
    }
});

test("private role checks and non-replayable prompt controls protect preview creation", async () => {
    const f = setup(301);
    await f.start();
    const button = new ImportButton();
    const original = f.replies.at(-1)!;
    const control = `${f.jobs()[0].id}:1:create`;
    const notices: string[] = [];
    const interaction = (user: string, id: string) => ({
        channelId: staff, channel: f.room, message: { id }, inGuild: () => true,
        deferUpdate: async () => {}, reply: async (args: { content: string }) => notices.push(args.content),
        editReply: async (args: { content: string }) => notices.push(args.content),
        user: { id: user },
    }) as unknown as ButtonInteraction;
    await button.execute(f.holder, interaction(id(56), original.id), control);
    await button.execute(f.holder, interaction(editor, id(7000)), control);
    assert.equal(f.activity.posts.length, 0);
    await button.execute(f.holder, interaction(editor, original.id), control);
    assert.equal(f.activity.posts.length, 5);
    await button.execute(f.holder, interaction(editor, original.id), control);
    assert.equal(f.activity.posts.length, 5);
    assert.match(notices.at(-1)!, /no longer active/);
    await f.send(ping + "cancel my import");
    assert.equal(f.jobs().length, 0);
});

test("legacy bot relays are explicit and never recommended for design credit", async () => {
    const f = setup(1);
    f.messages.get(id(100))!.author.bot = true;
    await f.start();
    assert.match(f.latest(), /couldn’t find eligible/);
    await f.follow("include bot posts");
    assert.match(f.latest(), /Device 1/);
    await f.follow("create all");
    assert.deepEqual(f.activity.sources[0].candidates, []);
    assert.deepEqual(f.activity.sources[0].contributors, []);
});

test("the forum walker includes all archived pages and active public threads, deduplicates and refuses a stalled cursor", async () => {
    const f = setup(0);
    const archived = Array.from({ length: 157 }, (_, i) => ({
        id: id(100 + i), parentId: archive, guildId, type: ChannelType.PublicThread, name: `Design ${i}`, archiveTimestamp: 10_000 - i,
    }));
    let stalled = false;
    const forum = {
        id: archive, guildId,
        threads: {
            fetchActive: async () => ({ threads: [archived[0], { ...archived[1], id: id(500) },
                { ...archived[0], id: id(501), type: ChannelType.PrivateThread }, { ...archived[0], id: id(502), parentId: id(9999) }] }),
            fetchArchived: async ({ before }: { before: number }) => {
                const page = archived.filter(t => stalled || !before || t.archiveTimestamp < before);
                return { threads: page.slice(0, 100), hasMore: page.length > 100 };
            },
        },
    };
    const job = new Job(f.holder, { kind: "Scan forum" });
    const posts = await publicPosts(forum as never, id(1000), job, async () => {});
    assert.equal(posts.length, 158);
    assert.equal(posts.at(-1)?.id, id(500));
    stalled = true;
    await assert.rejects(publicPosts(forum as never, id(1000), job, async () => {}), /earlier pages/);
    job.finish();
});

test("the agent can clarify grouping over several turns. An answer cannot submit a draft or grant itself access", async () => {
    const f = setup(6);
    await f.start();
    f.activity.answers.push(
        { action: "question", text: "Are separate comments separate designs?", grouping: "auto", numbers: [] },
        { action: "group", text: "", grouping: "message", numbers: [] },
        { action: "create", text: "Approved", grouping: "message", numbers: [1] },
    );
    await f.follow("These are from my old forum. What should we do?");
    assert.match(f.latest(), /separate comments/);
    await f.follow("Yes, the author usually put a new one in each comment.");
    assert.match(f.latest(), /6 groups/);
    assert.match(f.activity.prompts[1], /separate comments/);
    assert.doesNotMatch(f.activity.prompts[1], /Correction 2/);
    await f.follow("Which ones would be a good fit?");
    assert.equal(f.activity.posts.length, 0);
    assert.equal(f.activity.prompts.length, 3);
    await f.follow("cancel");
    assert.equal(f.jobs().length, 0);
});

test("a forum preview gathers each public discussion as its own draft, preserving the real source channel", async () => {
    const f = setup(0);
    const forum = f.text(archive, ChannelType.GuildForum);
    const threads = [f.text(id(400), ChannelType.PublicThread), f.text(id(401), ChannelType.PublicThread)];
    for (const [i, thread] of threads.entries()) {
        thread.name = "Archive design " + i;
        f.channels.set(thread.id, thread);
        const row = item(500 + i, thread.id, "A design with instructions.");
        f.messages.set(row.id, row);
    }
    Object.assign(forum, { threads: {
        fetchActive: async () => ({ threads: [threads[1]] }),
        fetchArchived: async () => ({ threads: [threads[0]], hasMore: false }),
    } });
    f.channels.set(archive, forum);
    await f.start();
    assert.match(f.latest(), /2 groups/);
    await f.follow("create all");
    assert.deepEqual(f.activity.sources.map(s => s.channelId), threads.map(t => t.id));
    assert.deepEqual(f.activity.posts.map(p => p.name), ["Archive design 0", "Archive design 1"]);
});

test("a restricted source cannot be previewed in a wider room or imported into a wider forum", async () => {
    const f = setup();
    f.legacy.permissionOverwrites.cache.set(guildId, { id: guildId, type: 0, allow: new PermissionsBitField(), deny: new PermissionsBitField(P.ViewChannel) });
    await f.start();
    assert.equal(f.activity.history, 0);
    assert.doesNotMatch(f.latest(), /Device/);
    assert.equal(f.jobs().length, 0);
});

test("explicit nonadjacent links and another thread can become one draft without the intervening conversation", async () => {
    const f = setup(102);
    const other = f.text(id(800), ChannelType.PublicThread);
    f.channels.set(other.id, other);
    f.messages.set(id(900), item(900, other.id, "Another part of the same build"));
    const url = (channel: string, key: number) => `https://discord.com/channels/${guildId}/${channel}/${id(key)}`;
    const selection = `${url(archive, 100)} ${url(archive, 201)} ${url(other.id, 900)}`;
    await f.send(ping + "make a submission from these posts " + selection);
    assert.match(f.latest(), /3 selected sources.*3 messages · 1 group/);
    await f.follow("create all");
    assert.equal(f.activity.sources.length, 1);
    const source = f.activity.sources[0];
    assert.deepEqual(source.messages, [id(100), id(201), id(900)]);
    assert.deepEqual(source.messageChannels, { [id(900)]: other.id });
    assert.equal(source.channelId, archive);
    const start = JSON.stringify(f.activity.posts[0]);
    assert.ok(start.includes(url(archive, 100)) && start.includes(url(other.id, 900)));
    assert.doesNotMatch(start, /Correction 99 for that/);
    await f.send(ping + "make a submission from these posts " + selection);
    await f.follow("create all");
    assert.equal(f.activity.posts.length, 1);
    assert.match(f.latest(), /1 reused/);
});

test("each selected thread must remain readable when merging or creating across sources", async () => {
    const f = setup(0);
    const topics = [f.text(id(800), ChannelType.PublicThread), f.text(id(801), ChannelType.PublicThread)];
    topics.forEach((topic, index) => {
        f.channels.set(topic.id, topic);
        for (let i = 0; i < 3; i++) {
            const row = item(900 + 3 * index + i, topic.id, "Part " + index + " with evidence " + i);
            f.messages.set(row.id, row);
        }
    });
    await f.send(ping + `import <#${topics[0].id}> and <#${topics[1].id}>`);
    assert.match(f.latest(), /6 messages · 2 groups/);
    await f.follow("merge 1 2");
    assert.match(f.latest(), /6 messages · 1 group/);
    f.channels.delete(topics[1].id);
    await f.follow("create all");
    assert.equal(f.activity.posts.length, 0);
    assert.doesNotMatch(f.latest(), /Part 0/);
});

test("natural language staff turns can scan an entire legacy archive through a real import tool, without approving its own plan",async () => {
    const f = setup(305);
    const original = f.holder.getBot();
    const agent = scriptedAgent(
        {tool:"preview_import",input:{grouping:"heading"}},
        {reply:"I grouped the designs by title. Review the preview."},
        {structured:{operation:"cancel"}},
    );
    Object.assign(f.holder,{getBot:() => ({...original,models:agent.models})});
    await f.send(`Our old catalogue is in <#${archive}>. ${ping} could we bring it over from the beginning, with a draft for each title?`);
    assert.equal(agent.prompts.length,2);
    assert.match(agent.prompts[1],/Device 1/);
    assert.equal(f.activity.history,5); // Six recent messages here, plus four full legacy-channel fetches.
    assert.equal(f.activity.posts.length,0);
    assert.match(f.latest(),/305 messages · 7 groups/);
    assert.equal(f.jobs().length,1);
    await f.follow("cancel");
    assert.equal(f.jobs().length,0);
});

test("an editor can ask the import agent about an off-page group and inspect its original messages",async () => {
    const f = setup(305);
    await f.start();
    const original = f.holder.getBot();
    const agent = scriptedAgent(
        {tool:"find_groups",input:{first:1,title:"Device 7"}},
        {tool:"read_group",input:{group:7,first:1}},
        {structured:{action:"rename",text:"Lamp reset",grouping:"auto",numbers:[7]}},
        {structured:{operation:"edit"}}, {structured:{operation:"cancel"}},
    );
    Object.assign(f.holder,{getBot:() => ({...original,models:agent.models})});
    await f.follow("Can you check the last device and call it Lamp reset if it has an update?");
    assert.equal(agent.prompts.length,3);
    assert.doesNotMatch(agent.prompts[0],/Device 7/);
    assert.match(agent.prompts[1],/Device 7/);
    assert.match(agent.prompts[2],/Correction 301/);
    assert.doesNotMatch(agent.prompts[2],/Correction 299/);
    await f.follow("next");
    assert.match(f.latest(),/Lamp reset/);
    assert.equal(f.activity.posts.length,0);
    await f.follow("cancel");
});
