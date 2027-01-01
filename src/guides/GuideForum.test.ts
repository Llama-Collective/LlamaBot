import "../testing/nativeStubs.js";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { ChannelType, Collection, ComponentType, MessageFlags, PermissionsBitField, PermissionFlagsBits, type ButtonInteraction, type GuildForumTag, type Message, type ModalBuilder, type ModalSubmitInteraction } from "discord.js";
import { splitCustomId } from "../components/CustomIds.js";
import { ConfigManager } from "../config/ConfigManager.js";
import { GuildConfigs } from "../config/GuildConfigs.js";
import { fakeGuild } from "../testing/FakeGuild.js";
import { modalFields } from "../testing/ModalFields.js";
import { checkModal } from "../ui/DiscordLimits.js";
import { WorkQueue } from "../utils/WorkQueue.js";
import type { GuideItem } from "./GuideTypes.js";

const { guidePosts, receiveGuideProposal, syncGuideForum, forumAddress, guideThreadDeleted } = await import("./GuideForum.js");
const { ForumReviewButton, ForumRejectButton, ForumAcceptModal, ForumEditButton } = await import("./GuideForumControls.js");
const { guidePage } = await import("./GuideBrowser.js");
const { guideReviewPage, GuideAcceptButton, postGuideDigest, updateGuideMessages } = await import("./GuideDigest.js");
const { GuideBotState } = await import("./GuideState.js");
const { changeGuides, readGuides } = await import("./GuideStore.js");

const id = (n: number) => String(1550000000000000000n + BigInt(n));
const guildId = id(1), forumId = id(2), bot = id(3), member = id(4), moderator = id(5), category = id(6);
const instruction = "Check whether the sorter recovers after the output fills.";
const approved = (over: Partial<GuideItem> = {}): GuideItem => ({
    id: "g-abc", kind: "check", text: instruction, scope: { guild: true }, strength: "should", status: "accepted",
    history: [{ by: moderator, action: "accepted", at: 1 }], evidence: [], rationale: "Private staff rationale.", ...over,
});

async function fixture(t: TestContext) {
    const root = await mkdtemp(path.join(process.cwd(), "test-guide-forum-"));
    t.after(() => rm(root, { recursive: true, force: true }));
    const holder = fakeGuild(["testingGuides"], guildId);
    holder.getConfigManager().setConfig(GuildConfigs.GUIDE_FORUM_ID, forumId);
    const state = await new ConfigManager(path.join(root, "bot_state.json")).loadConfig();
    const lock = new WorkQueue();
    const commits: string[] = [], replies: string[] = [], forms: ModalBuilder[] = [], tags: string[][] = [];
    const repo = {
        withRepoLock: lock.run.bind(lock), getChannelReferences: async () => [{ id: category, code: "IS", name: "item-sorters" }],
        commitAndPush: async (message: string) => { commits.push(message); return true; },
    };
    const switches = { failCreate: false, failTag: false, failFetch: false, permissions: PermissionFlagsBits.ViewChannel | PermissionFlagsBits.ReadMessageHistory };
    let next = 10;
    const actions: string[] = [];
    const posts = new Collection<string, ReturnType<typeof makeThread>>();
    const forum = {
        id: forumId, guildId, parentId: id(7), type: ChannelType.GuildForum,
        permissionsFor: () => new PermissionsBitField(switches.permissions),
        availableTags: ["Existing", "Pending", "Accepted", "Rejected"].map((name, i): GuildForumTag => ({ id: id(50 + i), name, moderated: true, emoji: null })),
        async setAvailableTags(tags: (Omit<GuildForumTag, "id"> & { id?: string })[]) {
            this.availableTags = tags.map((tag, i) => ({ ...tag, id: tag.id ?? id(50 + i) }));
            return this;
        },
        threads: {
            fetchActive: async (): Promise<unknown> => ({ threads: posts.filter(thread => !thread.archived) }),
            create: async ({ name, appliedTags, message }: { name: string; appliedTags: string[]; message: object }): Promise<unknown> => {
                actions.push("create");
                const thread = makeThread(true, name, message);
                thread.appliedTags = appliedTags;
                if (switches.failCreate) throw new Error("Lost Discord reply after create");
                return thread;
            },
        },
    };
    function makeThread(automatic = false, name = "Member's test", body: object = { content: instruction }) {
        const threadId = id(next++);
        const values = new Collection<string, Message>();
        const message = (messageId: string, user: string, value: object) => {
            const json = JSON.parse(JSON.stringify(value));
            const components = (json.components ?? []).map((row: { components: { custom_id: string }[] }) => ({
                components: row.components.map(b => ({ customId: b.custom_id })),
            }));
            return { id: messageId, author: { id: user, bot: user === bot }, channelId: threadId, channel: thread,
                guildId, system: false, content: json.content ?? "", components, rendered: JSON.stringify(json) } as unknown as Message;
        };
        const thread = {
            id: threadId, name, guildId, parent: forum, parentId: forum.id, type: ChannelType.PublicThread, archived: false,
            appliedTags: [id(50)], isThread: () => true, values,
            fetchStarterMessage: async () => values.get(threadId),
            send: async (options: object) => {
                actions.push("send");
                const result = message(id(next++), bot, options);
                values.set(result.id, result);
                return result;
            },
            setArchived: async (value: boolean) => { thread.archived = value; actions.push("archived " + value); },
            setName: async (value: string) => { thread.name = value; },
            setAppliedTags: async (value: string[]) => {
                if (switches.failTag) throw new Error("Tag failure");
                thread.appliedTags = value;
                tags.push(value);
            },
            messages: {
                fetch: async (options: { message?: string }) => {
                    if (switches.failFetch) throw new Error("Discord offline");
                    return options.message ? values.get(options.message) : values;
                },
                edit: async (messageId: string, options: object) => {
                    assert.equal(values.get(messageId)?.author.id, bot);
                    const fresh = message(messageId, bot, options);
                    values.set(messageId, fresh);
                    actions.push("edit");
                    return fresh;
                },
            },
        };
        values.set(threadId, message(threadId, automatic ? bot : member, body));
        posts.set(threadId, thread);
        return thread;
    }
    const cards: string[] = [];
    const digest = {
        id: id(8), isSendable: () => true,
        send: async (value: object) => { cards.push(JSON.stringify(value)); return { id: id(9) }; },
        messages: { edit: async (message: string, value: object) => {
            assert.equal(message, id(9));
            cards.push(JSON.stringify(value));
        } },
    };
    const guild = {
        channels: { fetch: async (channel: string) => channel === forumId ? forum : channel === digest.id ? digest : posts.get(channel) },
        members: { cache: new Map([[moderator, { displayName: "Sky" }]]), fetch: async () => null },
    };
    Object.assign(holder, { getGuildFolder: () => root, getBotState: () => state, getGuild: () => guild,
        getBot: () => ({ client: { user: { id: bot } } }), getRepositoryManager: () => repo });
    const click = (thread: ReturnType<typeof makeThread>, admin = true) => ({
        guildId, channelId: thread.id, channel: thread, user: { id: admin ? moderator : member },
        message: { id: thread.values.last()!.id, flags: { has: () => false } }, inGuild: () => true, inCachedGuild: () => true,
        member: { roles: { cache: new Map() } }, memberPermissions: { has: () => admin },
        deferReply: async (r: { flags: number }) => { assert.equal(r.flags, MessageFlags.Ephemeral); },
        reply: async (v: { content: string }) => replies.push(v.content), editReply: async (v: { content: string }) => replies.push(v.content),
        showModal: async (form: ModalBuilder) => { checkModal(form); forms.push(form); },
    } as unknown as ButtonInteraction);
    const review = (thread: ReturnType<typeof makeThread>, admin = true) =>
        new ForumReviewButton().execute(holder, click(thread, admin), "g-" + thread.id);
    const submit = async (thread: ReturnType<typeof makeThread>, selected?: string, admin = true) => {
        const modal = new ForumAcceptModal();
        const target = modal.customId.read(splitCustomId(forms.at(-1)!.toJSON().custom_id).args);
        assert.ok(target);
        const fields = modalFields({ text: "Verify correct output after clearing an obstruction.", kind: ["procedure"], strength: ["must"] });
        fields.fields.set("category", { type: ComponentType.ChannelSelect, id: 10, customId: "category", values: selected ? [selected] : [] });
        await modal.execute(holder, { ...click(thread, admin), fields } as unknown as ModalSubmitInteraction, target);
    };
    const rendered = (message: Message) => (message as unknown as { rendered: string }).rendered;
    const labels = (thread: ReturnType<typeof makeThread>) => thread.appliedTags.map(value => forum.availableTags.find(tag => tag.id === value)?.name);
    return { holder, state, posts, forum, tags, labels, actions, commits, replies, forms, makeThread, click, review, submit, switches, rendered, digest, cards };
}

test("member proposals stay out of Git until an authorized acceptance, then keep their original post and discussion", async t => {
    const f = await fixture(t);
    const thread = f.makeThread(), original = thread.values.first()!, key = "g-" + thread.id;
    await Promise.all([receiveGuideProposal(f.holder, original), receiveGuideProposal(f.holder, original)]);
    await receiveGuideProposal(f.holder, { ...original, id: id(99) } as Message);
    assert.deepEqual(f.actions, ["send"]);
    assert.equal(guidePosts(f.holder)[key].status, "pending");
    assert.deepEqual(thread.appliedTags, [id(51), id(50)]);
    assert.match(f.rendered(thread.values.last()!), /Review & accept/);
    assert.match((await guideReviewPage(f.holder, { page: 1 }, f.click(thread))).content, /1 member proposal/);
    assert.equal((await readGuides(f.holder)).items.length, 0);
    assert.equal(f.commits.length, 0);
    await f.review(thread, false);
    assert.equal(f.forms.length, 0);
    await f.review(thread);
    assert.equal(f.forms.length, 1);
    assert.ok(JSON.stringify(f.forms[0]).includes(instruction));
    await f.submit(thread, category, false);
    await f.submit(thread, id(90));
    assert.equal(f.commits.length, 0);
    await Promise.all([f.submit(thread, category), f.submit(thread, category)]);
    const items = (await readGuides(f.holder)).items;
    assert.equal(items.length, 1);
    assert.equal(f.commits.length, 1);
    assert.equal(items[0].id, key);
    assert.equal(items[0].status, "accepted");
    assert.equal(items[0].kind, "procedure");
    assert.equal(items[0].strength, "must");
    assert.equal(items[0].scope.category, "IS");
    assert.equal(items[0].history.at(-1)?.by, moderator);
    assert.equal(items[0].text, "Verify correct output after clearing an obstruction.");
    assert.equal(thread.values.size, 2);
    assert.equal(thread.values.first(), original);
    assert.equal(original.content, instruction);
    assert.deepEqual(f.labels(thread), ["Accepted", "Procedure", "Must", "Category only", "Existing"]);
    assert.match(f.rendered(thread.values.last()!), /Accepted by Sky/);
    assert.ok(f.rendered(thread.values.last()!).includes(items[0].text));
    assert.ok(JSON.stringify(await guidePage(f.holder, { page: 1 }, f.click(thread, false))).includes(forumAddress(f.holder, key)!));
    await syncGuideForum(f.holder, true);
    assert.deepEqual(f.actions, ["send", "edit"]);
    await new ForumEditButton().execute(f.holder, f.click(thread), key);
    assert.match(JSON.stringify(f.forms.at(-1)), /gd-update/);
});

test("members can always read accepted tests while links and proposal counts follow current forum permissions", async t => {
    const f = await fixture(t);
    const item = approved();
    await changeGuides(f.holder, "seed", files => { files.items.push(item); return true; });
    const pending = f.makeThread();
    await syncGuideForum(f.holder, true);
    const accepted = guidePosts(f.holder)[item.id];
    const reader = f.click(pending, false);
    const render = async () => JSON.stringify(await guidePage(f.holder, { page: 1 }, reader));
    const review = async () => (await guideReviewPage(f.holder, { page: 1 }, f.click(pending))).content;
    assert.match(await render(), /Browse testing forum/);
    assert.ok((await render()).includes(accepted.thread));
    assert.match(await review(), /1 member proposal/);
    for (const permission of [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.ReadMessageHistory, 0n]) {
        f.switches.permissions = permission;
        const text = await render();
        assert.ok(text.includes(instruction));
        assert.ok(!text.includes(forumId) && !text.includes(accepted.thread));
        assert.doesNotMatch(text, /Browse testing forum|Discussion|Edit an accepted item/);
        assert.doesNotMatch(await review(), /member proposal|<#/);
    }
    assert.ok(!JSON.stringify(await guidePage(f.holder, { page: 1 })).includes(forumId));
});

test("members cannot self-accept, changed starters and retired controls cannot commit, and rejection requires no explanation", async t => {
    const f = await fixture(t);
    const thread = f.makeThread(), key = "g-" + thread.id;
    await receiveGuideProposal(f.holder, thread.values.first()!);
    await f.review(thread);
    Object.assign(thread.values.first()!, { content: "Updated test after the form was opened." });
    await f.submit(thread);
    assert.match(f.replies.at(-1)!, /proposal changed/);
    const reject = new ForumRejectButton();
    await reject.execute(f.holder, f.click(thread, false), key);
    assert.equal(guidePosts(f.holder)[key].status, "pending");
    await f.review(thread);
    await reject.execute(f.holder, f.click(thread), key);
    await f.submit(thread);
    assert.deepEqual(thread.appliedTags, [id(53), id(50)]);
    assert.match(f.rendered(thread.values.last()!), /Rejected by Sky/);
    assert.equal(thread.values.last()!.components.length, 0);
    assert.equal(guidePosts(f.holder)[key].status, "rejected");
    assert.equal(f.commits.length, 0);
    assert.equal(forumAddress(f.holder, key), undefined);
    assert.doesNotMatch(JSON.stringify(guidePosts(f.holder)), /Updated test/);
});

test("a missed member post is discovered at startup, accepted server-wide by default and never copied into a new thread", async t => {
    const f = await fixture(t);
    const thread = f.makeThread();
    await syncGuideForum(f.holder, true);
    await f.review(thread);
    await f.submit(thread);
    assert.deepEqual((await readGuides(f.holder)).items[0].scope, { guild: true });
    await syncGuideForum(f.holder, true);
    assert.equal(f.posts.size, 1);
    assert.equal(thread.values.size, 2);
    assert.match(f.rendered(thread.values.last()!), /Whole server/);
    await guideThreadDeleted(f.holder, thread as never);
    f.posts.delete(thread.id);
    await syncGuideForum(f.holder, true);
    assert.equal(f.posts.size, 0);
    assert.equal(forumAddress(f.holder, "g-" + thread.id), undefined);
    assert.equal((await readGuides(f.holder)).items[0].status, "accepted");
});

test("staff proposals stay private and only the accepted instruction reaches the public forum", async t => {
    const f = await fixture(t);
    const suggestion = approved({ status: "proposed", history: [], expiresAt: Date.now() + 100_000 });
    await changeGuides(f.holder, "seed", files => {
        files.items.push(suggestion, approved({ id: "old", text: "Rejected test", status: "rejected" }));
        return true;
    });
    await syncGuideForum(f.holder, true);
    assert.equal(f.posts.size, 0);
    await new GuideAcceptButton().execute(f.holder, { ...f.click(f.makeThread(true)), message: undefined } as unknown as ButtonInteraction, suggestion.id);
    const thread = f.posts.last()!;
    assert.equal(thread.name, instruction.slice(0, -1));
    assert.deepEqual(f.labels(thread), ["Accepted", "Check", "Should", "Whole server"]);
    assert.equal(thread.values.first()!.content, instruction);
    assert.doesNotMatch(f.rendered(thread.values.first()!), /Private staff|Rejected test|evidence|gd-a\|/);
    assert.deepEqual(f.actions, ["create"]);
    thread.archived = true;
    await changeGuides(f.holder, "correct", files => { files.items[0].text = "Run the revised test with the output full."; return true; });
    await syncGuideForum(f.holder);
    assert.equal(thread.values.first()!.content, "Run the revised test with the output full.");
    assert.deepEqual(f.actions, ["create", "archived false", "edit", "archived true"]);
    assert.equal(thread.archived, true);
    await changeGuides(f.holder, "retire", files => { files.items[0].status = "retired"; return true; });
    await syncGuideForum(f.holder);
    assert.deepEqual(thread.appliedTags, []);
    assert.match(f.rendered(thread.values.first()!), /Retired testing check/);
    assert.equal(forumAddress(f.holder, suggestion.id), undefined);
});

test("accept creates a tagged post before linking the original staff embed and restores the link on older cards", async t => {
    const f = await fixture(t);
    f.holder.getConfigManager().setConfig(GuildConfigs.GUIDE_DIGEST_CHANNEL_ID, f.digest.id);
    const suggestion = approved({ status: "proposed", history: [], expiresAt: Date.now() + 100_000 });
    await changeGuides(f.holder, "seed", files => { files.items.push(suggestion); return true; });
    await postGuideDigest(f.holder);
    assert.equal(f.cards.length, 1);
    assert.doesNotMatch(f.cards[0], /View forum post|discord.com\/channels/);
    assert.equal(f.posts.size, 0);
    const press = { ...f.click(f.makeThread(true)), message: undefined } as unknown as ButtonInteraction;
    await new GuideAcceptButton().execute(f.holder, press, suggestion.id);
    const thread = f.posts.last()!;
    const url = `https://discord.com/channels/${guildId}/${thread.id}`;
    assert.deepEqual(f.labels(thread), ["Accepted", "Check", "Should", "Whole server"]);
    assert.equal(f.cards.length, 2);
    const check = () => {
        const card = JSON.parse(f.cards.at(-1)!);
        assert.equal(card.embeds[0].url, url);
        assert.equal(card.embeds[0].footer.text, "Accepted by Sky");
        assert.equal(card.components[0].components[0].label, "View forum post");
        assert.equal(card.components[0].components[0].url, url);
        assert.doesNotMatch(JSON.stringify(card.components), /custom_id/);
    };
    check();
    const receipt = f.state.getConfig(GuideBotState.GUIDES)!.digest[suggestion.id];
    assert.equal(receipt.messageId, id(9));
    assert.equal(receipt.forumURL, url);
    await updateGuideMessages(f.holder);
    assert.equal(f.cards.length, 2);
    delete receipt.forumURL;
    await updateGuideMessages(f.holder);
    assert.equal(f.cards.length, 3);
    check();
    assert.deepEqual(f.actions, ["create"]);
    assert.ok(await guideThreadDeleted(f.holder, thread as never));
    await postGuideDigest(f.holder, Date.now(), true);
    assert.doesNotMatch(f.cards.at(-1)!, /View forum post|discord.com\/channels/);
    assert.deepEqual(JSON.parse(f.cards.at(-1)!).components, []);
    assert.equal(f.commits.length, 1);
});

test("a lost forum response keeps the approved decision, then recovers the same discussion link", async t => {
    const f = await fixture(t);
    f.holder.getConfigManager().setConfig(GuildConfigs.GUIDE_DIGEST_CHANNEL_ID, f.digest.id);
    await changeGuides(f.holder, "seed", files => {
        files.items.push(approved({ status: "proposed", history: [] }));
        return true;
    });
    await postGuideDigest(f.holder);
    await changeGuides(f.holder, "approve", files => { files.items[0] = approved(); return true; });
    f.switches.failCreate = true;
    t.mock.method(console, "error", () => {});
    await updateGuideMessages(f.holder);
    assert.match(f.cards.at(-1)!, /Accepted by Sky/);
    assert.doesNotMatch(f.cards.at(-1)!, /View forum post/);
    f.switches.failCreate = false;
    await updateGuideMessages(f.holder);
    assert.equal(f.posts.size, 1);
    assert.equal(JSON.parse(f.cards.at(-1)!).embeds[0].url, `https://discord.com/channels/${guildId}/${f.posts.first()!.id}`);
    assert.equal(f.actions.filter(action => action === "create").length, 1);
});

test("the forum fills missing tag icons once and preserves existing IDs, custom emoji and unrelated tags", async t => {
    const f = await fixture(t);
    const existing = structuredClone(f.forum.availableTags[0]);
    const custom = { id: id(101), name: null };
    f.forum.availableTags[1].emoji = custom;
    const calls = t.mock.method(f.forum, "setAvailableTags");
    await syncGuideForum(f.holder, true);
    await syncGuideForum(f.holder, true);
    assert.equal(calls.mock.calls.length, 1);
    const [other, pending, accepted, rejected, ...rest] = f.forum.availableTags;
    assert.deepEqual(other, existing);
    assert.deepEqual(pending.emoji, custom);
    assert.equal(accepted.id, id(52));
    assert.equal(accepted.emoji?.name, "✅");
    assert.equal(rejected.emoji?.name, "🚫");
    assert.ok(rest.every(tag => tag.emoji?.name));
    assert.equal(new Set(rest.map(tag => tag.emoji?.name)).size, 10);
});

test("existing guide posts gain filters in place, repair missing tags and track edits without losing independent tags", async t => {
    const f = await fixture(t);
    const before = approved({ kind: "procedure" });
    await changeGuides(f.holder, "add", files => { files.items.push(before); return true; });
    await syncGuideForum(f.holder);
    const thread = f.posts.first()!;
    assert.deepEqual(f.labels(thread), ["Accepted", "Procedure", "Should", "Whole server"]);
    assert.equal(f.forum.availableTags.length, 14);
    assert.ok(f.forum.availableTags.every(tag => tag.moderated));
    const saved = guidePosts(f.holder)[before.id];
    delete saved.labels;
    f.forum.availableTags = f.forum.availableTags.slice(0, 4);
    thread.appliedTags = [id(52), id(50)];
    thread.archived = true;
    await syncGuideForum(f.holder, true);
    assert.deepEqual(f.labels(thread), ["Accepted", "Procedure", "Should", "Whole server", "Existing"]);
    assert.deepEqual(f.actions, ["create", "archived false", "archived true"]);
    assert.equal(f.tags.length, 1);
    await syncGuideForum(f.holder, true);
    assert.equal(f.tags.length, 1);
    thread.archived = false;
    thread.appliedTags = [id(50)];
    await syncGuideForum(f.holder, true);
    assert.deepEqual(f.labels(thread), ["Accepted", "Procedure", "Should", "Whole server", "Existing"]);
    await changeGuides(f.holder, "narrow scope", files => {
        Object.assign(files.items[0], { kind: "pitfall", strength: "consider", scope: { category: "IS" } });
        return true;
    });
    await syncGuideForum(f.holder);
    assert.deepEqual(f.labels(thread), ["Accepted", "Pitfall", "Consider", "Category only", "Existing"]);
    assert.equal(thread.values.size, 1);
    assert.equal(f.posts.size, 1);
    assert.equal(f.actions.filter(a => a === "edit").length, 1);
});

test("a lost forum create response and a failed status tag retry without duplicating posts", async t => {
    const f = await fixture(t);
    await changeGuides(f.holder, "add", files => { files.items.push(approved()); return true; });
    f.switches.failCreate = true;
    await assert.rejects(syncGuideForum(f.holder), /Lost Discord/);
    f.switches.failCreate = false;
    await Promise.all([syncGuideForum(f.holder), syncGuideForum(f.holder)]);
    assert.equal(f.posts.size, 1);
    assert.equal(f.actions.filter(a => a === "create").length, 1);
    const thread = f.makeThread();
    f.switches.failTag = true;
    await assert.rejects(receiveGuideProposal(f.holder, thread.values.first()!)!, /Tag failure/);
    f.switches.failTag = false;
    await syncGuideForum(f.holder, true);
    assert.equal(f.actions.filter(a => a === "send").length, 1);
    assert.deepEqual(thread.appliedTags, [id(51), id(50)]);
});

test("other forums, other guilds, bots and an archive with guides disabled are ignored", async t => {
    const f = await fixture(t);
    const thread = f.makeThread();
    const starter = thread.values.first()!;
    thread.parentId = id(90);
    await receiveGuideProposal(f.holder, starter);
    thread.parentId = forumId;
    thread.guildId = id(91);
    await receiveGuideProposal(f.holder, starter);
    thread.guildId = guildId;
    await receiveGuideProposal(f.holder, f.makeThread(true).values.first()!);
    f.holder.getConfigManager().setConfig(GuildConfigs.BOT_FEATURES, []);
    await receiveGuideProposal(f.holder, starter);
    await syncGuideForum(f.holder, true);
    assert.equal(f.actions.length, 0);
    assert.deepEqual(guidePosts(f.holder), {});
});
