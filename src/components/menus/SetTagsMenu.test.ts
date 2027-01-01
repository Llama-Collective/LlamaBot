import "../../testing/nativeStubs.js";
import assert from "node:assert/strict";
import { test } from "node:test";
import { ChannelType, type StringSelectMenuInteraction } from "discord.js";
import { fakeGuild } from "../../testing/FakeGuild.js";
import { ConfigManager } from "../../config/ConfigManager.js";
import { SubmissionConfigs as C } from "../../submissions/SubmissionConfigs.js";
import type { Submission } from "../../submissions/Submission.js";
import type { Tag } from "../../submissions/Tag.js";

const { SetTagsMenu } = await import("./SetTagsMenu.js");
const { applyPending } = await import("../../agent/ApplyPending.js");

const available = Array.from({length: 7}, (_, i) => ({ id: String(i), name: "Tag " + i, moderated: !i, emoji: null }));
const tag = (i: number) => ({ id: String(i), name: available[i].name });

async function fixture(tags: Tag[] | null) {
    const holder = fakeGuild(["panel"]);
    const config = new ConfigManager("tags-never-written.json");
    config.setConfig(C.ARCHIVE_CHANNEL_ID, "forum");
    config.setConfig(C.TAGS, tags);
    const forum = { id: "forum", type: ChannelType.GuildForum, availableTags: [...available] };
    const sub = {
        getId: () => "thread", getGuildHolder: () => holder, getConfigManager: () => config,
        statusUpdated: async () => {}, save: async () => {}, checkReview: async () => {},
    } as unknown as Submission;
    Object.assign(holder, {
        getSubmissionsManager: () => ({ getSubmission: async () => sub }),
        getGuild: () => ({ channels: { fetch: async () => forum } }),
    });
    const menu = new SetTagsMenu();
    const sent: string[] = [];
    const owner = { id: "author" };
    const interaction = {
        user: owner, member: { user: owner }, memberPermissions: { has: () => false }, channelId: sub.getId(),
        channel: { ownerId: owner.id, isThread: () => true }, inGuild: () => true, inCachedGuild: () => true,
        component: (await menu.getBuilder(holder, false, sub)).toJSON(),
        reply: async (options: { content: string }) => { sent.push(options.content); },
        replied: true, followUp: async (options: { content: string }) => { sent.push(options.content); },
    } as unknown as StringSelectMenuInteraction;
    const pick = (...values: string[]) => menu.execute(holder, Object.assign(interaction, { values }));
    const pending = { id: "p", requestedBy: "agent", forUser: owner.id, at: 1, summary: "Change the tags" };
    const add = (...ids: string[]) => applyPending(interaction, sub, { ...pending, kind: "tags", add: ids, remove: [] });
    const confirm = () => applyPending(interaction, sub, {
        ...pending, kind: "checklist", reasons: {}, tags: [tag(2)], archiveChannelId: forum.id,
    });
    return { config, forum, pick, sent, add, confirm, holder, interaction, sub };
}

test("restoring a moderated tag cannot make a picker selection exceed Discord's five tags", async () => {
    const f = await fixture([tag(0)]);
    await f.pick("1", "2", "3", "4", "5");
    assert.deepEqual(f.config.getConfig(C.TAGS), [tag(0)]);
    assert.match(f.sent.at(-1)!, /five|5/);
    await f.pick("1", "2", "3", "4");
    assert.deepEqual(f.config.getConfig(C.TAGS)?.map(t => t.id).sort(), ["0", "1", "2", "3", "4"]);
});

test("a menu opened before a tag was removed or another editor saved cannot overwrite the current choices", async () => {
    const removed = await fixture([tag(1)]);
    removed.forum.availableTags = available.filter(t => t.id !== "2");
    await removed.pick("2");
    assert.deepEqual(removed.config.getConfig(C.TAGS), [tag(1)]);
    assert.match(removed.sent.at(-1)!, /changed|reopen/i);
    const edited = await fixture([tag(1)]);
    edited.config.setConfig(C.TAGS, [tag(3)]);
    await edited.pick("2");
    assert.deepEqual(edited.config.getConfig(C.TAGS), [tag(3)]);
});

test("confirmed suggestions obey the same tag limit and leave unavailable choices unanswered", async () => {
    const tags = [0,1,2,3,4].map(tag);
    const full = await fixture(tags);
    assert.equal((await full.add("5")).ok, false);
    assert.deepEqual(full.config.getConfig(C.TAGS), tags);
    const stale = await fixture(null);
    stale.forum.availableTags = available.filter(t => t.id !== "2");
    assert.equal((await stale.confirm()).ok, false);
    assert.equal(stale.config.getConfig(C.TAGS), null);
    stale.forum.availableTags = [...available];
    assert.equal((await stale.confirm()).ok, true);
    assert.deepEqual(stale.config.getConfig(C.TAGS), [tag(2)]);
});

test("an interrupted channel change never leaves the new forum paired with the old tag IDs", async t => {
    const { GuildConfigs } = await import("../../config/GuildConfigs.js");
    const { SetArchiveChannelMenu } = await import("./SetArchiveChannelMenu.js");
    const { holder, config, interaction, forum, sub } = await fixture([tag(1), tag(2)]);
    holder.getConfigManager().setConfig(GuildConfigs.ARCHIVE_CATEGORY_IDS, ["category"]);
    Object.assign(forum, { id: "next", parentId: "category", availableTags: [{ ...available[1], id: "new" }] });
    Object.assign(interaction, { values: ["next"], reply: async () => { throw new Error("interrupted"); } });
    const save = t.mock.method(sub, "save");
    await assert.rejects(new SetArchiveChannelMenu().execute(holder, interaction), /interrupted/);
    assert.equal(config.getConfig(C.ARCHIVE_CHANNEL_ID), "next");
    assert.deepEqual(config.getConfig(C.TAGS), [{ id: "new", name: "Tag 1" }]);
    assert.equal(save.mock.callCount(), 1);
});
