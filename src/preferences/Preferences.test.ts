import "../testing/nativeStubs.js";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { ChannelType, PermissionsBitField, PermissionFlagsBits as P, type GuildMember } from "discord.js";
import { ConfigManager } from "../config/ConfigManager.js";
import { GuildConfigs as G } from "../config/GuildConfigs.js";
import { UserSubscriptionManager } from "../config/UserSubscriptionManager.js";
import { BotStateConfigs as B } from "../features/BotState.js";
import { fakeGuild } from "../testing/FakeGuild.js";
import { UserManager } from "../support/UserManager.js";

const { applyPreference, capacityOf, preparePreference, profile, setCapacity, setDigest, settingsPage, togglePreference } =
    await import("./Preferences.js");
const id = (i: number) => String(1500000000000000000n + BigInt(i));
const guild = id(1),
    actor = id(2),
    other = id(3),
    room = id(4),
    before = id(5),
    hidden = id(6),
    changed = id(7),
    forum = id(8);

async function fixture(t: TestContext) {
    const folder = await fs.mkdtemp(path.join(process.cwd(), ".test-preferences-"));
    t.after(() => fs.rm(folder, { recursive: true, force: true }));
    const holder = fakeGuild(["staffAssistant", "editorAssignments", "panel", "reviewBoard"], guild);
    const subscriptions = new UserSubscriptionManager(path.join(folder, "subscriptions.json"));
    const users = new UserManager(path.join(folder, "users"));
    const state = await new ConfigManager(path.join(folder, "bot_state.json")).loadConfig();
    const config = await new ConfigManager(path.join(folder, "config.json")).loadConfig();
    config.setConfig(G.BOT_FEATURES, holder.getConfigManager().getConfig(G.BOT_FEATURES));
    config.setConfig(G.EDITOR_ROLE_IDS, ["editors"]);
    config.setConfig(G.ENDORSE_ROLE_IDS, ["endorsers"]);
    config.setConfig(G.ARCHIVE_CATEGORY_IDS, ["archive"]);
    const roles = new Set(["editors"]);
    const member = {
        id: actor,
        user: { id: actor, bot: false, username: "Test editor" },
        roles: { cache: roles },
        permissions: new PermissionsBitField(),
    } as unknown as GuildMember;
    const channels = new Map(
        [before, hidden, changed, room, forum].map((key) => [
            key,
            {
                id: key,
                parentId: "archive",
                guildId: guild,
                type: key === room ? ChannelType.GuildText : ChannelType.GuildForum,
                isThread: () => false,
                permissionsFor: () => new PermissionsBitField(key === hidden ? 0n : P.ViewChannel | P.ReadMessageHistory),
            },
        ])
    );
    const helpers: string[] = [];
    Object.assign(holder, {
        getGuildFolder: () => folder,
        getBotState: () => state,
        getConfigManager: () => config,
        getGuild: () => ({
            id: guild,
            channels: { fetch: async (key?: string) => (key ? channels.get(key) : channels) },
            members: { fetch: async ({ user }: { user: string }) => (user === actor ? member : null) },
        }),
        getSubmissionsManager: () => ({ getSubmissionsList: async () => [], cachedSubmission: () => undefined }),
        getSubmissionsChannelId: () => forum,
        getUserManager: () => users,
        getUserSubscriptionManager: () => subscriptions,
        checkHelper: async ({ id }: { id: string }) => {
            helpers.push(id);
        },
    });
    return { folder, holder, subscriptions, users, state, config, member, roles, helpers, channels };
}

test("pause and resume survive a reload, including the old no-limit and zero-capacity cases", async (t) => {
    const { folder, holder, state, member } = await fixture(t);
    state.setConfig(B.EDITOR_CAPACITY, { [other]: 5 });
    for (const initial of [4, -1]) {
        await setCapacity(holder, actor, initial);
        await setCapacity(holder, actor, 0);
        await setCapacity(holder, actor, 0);
        const reload = await new ConfigManager(path.join(folder, "bot_state.json")).loadConfig();
        assert.equal(reload.getConfig(B.EDITOR_CAPACITY)[actor], 0);
        assert.equal(reload.getConfig(B.EDITOR_RESUME_LIMIT)[actor], initial === 4 ? 4 : undefined);
        const resume = await preparePreference(holder, member, { setting: "capacity", limit: "resume" });
        await applyPreference(holder, actor, room, resume, false);
        assert.deepEqual(capacityOf(holder, actor), { limit: initial === 4 ? 4 : null, resume: null });
        assert.equal(capacityOf(holder, other).limit, 5);
    }
    state.setConfig(B.EDITOR_CAPACITY, { [actor]: 0 });
    const resume = await preparePreference(holder, member, { setting: "capacity", limit: "resume" });
    await applyPreference(holder, actor, room, resume, false);
    assert.equal(capacityOf(holder, actor).limit, null);
    await assert.rejects(setCapacity(holder, actor, 101));
});

test("a failed save rolls back editor capacity and the digest instead of reporting success", async (t) => {
    const { holder, state, config } = await fixture(t);
    await setCapacity(holder, actor, 4);
    await setDigest(holder, other, true);
    state.saveConfigOrThrow = config.saveConfigOrThrow = async () => {
        throw new Error("storage unavailable");
    };
    await assert.rejects(setCapacity(holder, actor, 0));
    assert.deepEqual(capacityOf(holder, actor), { limit: 4, resume: null });
    await assert.rejects(setDigest(holder, actor, true));
    assert.deepEqual(config.getConfig(G.DIGEST_SUBSCRIBERS), [other]);
});

test("two concurrent preference confirmations cannot overwrite a newer value", async (t) => {
    const { holder, member } = await fixture(t);
    const plans = await Promise.all([1, 4].map((limit) => preparePreference(holder, member, { setting: "capacity", limit })));
    const outcomes = await Promise.allSettled(plans.map((plan) => applyPreference(holder, actor, room, plan, false)));
    assert.deepEqual(
        outcomes.map((item) => item.status),
        ["fulfilled", "rejected"]
    );
    assert.equal(capacityOf(holder, actor).limit, 1);
});

test("category follows are per member, durable, validated against current access and safe under concurrent edits", async (t) => {
    const { holder, folder, subscriptions, member, channels } = await fixture(t);
    await Promise.all([subscriptions.subscribeUserTo(other, [before]), subscriptions.subscribeUserTo(actor, [changed])]);
    const all = await preparePreference(holder, member, { setting: "subscription", enabled: true, channel: "all" });
    await applyPreference(holder, actor, room, all, false);
    const second = new UserSubscriptionManager(path.join(folder, "subscriptions.json"));
    assert.deepEqual(await second.channelsFor(actor), [before, changed]);
    assert.deepEqual(await second.channelsFor(other), [before]);
    await assert.rejects(preparePreference(holder, member, { setting: "subscription", enabled: true, channel: hidden }));
    await assert.rejects(preparePreference(holder, member, { setting: "subscription", enabled: true, channel: forum }));
    const single = await preparePreference(holder, member, { setting: "subscription", enabled: false, channel: changed });
    channels.delete(changed);
    await assert.rejects(applyPreference(holder, actor, room, single, false));
    assert.deepEqual((await profile(holder, member)).subscriptions, [before]);
    const clear = await preparePreference(holder, member, { setting: "subscription", enabled: false, channel: "all" });
    await applyPreference(holder, actor, room, clear, false);
    assert.deepEqual(await second.channelsFor(actor), []);
    assert.deepEqual(await second.channelsFor(other), [before]);
    await fs.writeFile(path.join(folder, "subscriptions.json"), "not json");
    await assert.rejects(subscriptions.subscribeUserTo(actor, [before]));
    assert.equal(await fs.readFile(path.join(folder, "subscriptions.json"), "utf8"), "not json");
});

test("opting out shows an unavailable editor without losing the ceiling or disclosing the reason to teammates", async (t) => {
    const { holder, member } = await fixture(t);
    const { teamLimits } = await import("../review/QueueClaims.js");
    await setCapacity(holder, actor, 4);
    await togglePreference(holder, actor, member.user.username, "contact");
    assert.equal((await teamLimits(holder, [actor]))[actor], 0);
    assert.equal(capacityOf(holder, actor).limit, 4);
    assert.match(JSON.stringify(settingsPage(await profile(holder, member))), /Reviews  ·  Paused/);
    await togglePreference(holder, actor, member.user.username, "contact");
    assert.equal((await teamLimits(holder, [actor]))[actor], 4);
});

test("an older points update cannot reset preferences and a preference update cannot overwrite points", async (t) => {
    const { holder, users, member } = await fixture(t);
    const stale = await users.getOrCreateUserData(actor, "Test editor");
    const first = await preparePreference(holder, member, { setting: "contact", enabled: false });
    await assert.rejects(applyPreference(holder, other, room, first, false), /another member/);
    await applyPreference(holder, actor, room, first, false);
    stale.thankedCountTotal = 82;
    await users.saveUserData(stale);
    const saved = await users.getUserData(actor);
    assert.equal(saved?.doNotContact, true);
    const role = { ...saved!, disableRole: true };
    await users.saveUserData({ ...saved!, thankedCountTotal: 83 });
    await users.saveUserData(role, "disableRole");
    assert.equal((await users.getUserData(actor))?.thankedCountTotal, 83);
});

test("contact, earned helper role, and digest are independent and the model never gets moderation or thanks data", async (t) => {
    const { holder, roles, member, helpers, users, config } = await fixture(t);
    const user = await users.getOrCreateUserData(actor, "Test editor");
    user.thankedCountTotal = 99;
    user.llmWarnings = [{ messageId: id(9), reason: "never expose", timestamp: 1 }];
    await users.saveUserData(user);
    roles.clear();
    roles.add("endorsers");
    const digest = await preparePreference(holder, member, { setting: "digest", enabled: true });
    roles.clear();
    await assert.rejects(applyPreference(holder, actor, room, digest, false));
    roles.add("endorsers");
    await applyPreference(holder, actor, room, digest, false);
    const helper = await preparePreference(holder, member, { setting: "helper", enabled: false });
    await applyPreference(holder, actor, room, helper, false);
    await togglePreference(holder, actor, member.user.username, "contact");
    const data = await profile(holder, member);
    assert.deepEqual(data, { assignments: undefined, helper: false, digest: true, contact: false, subscriptions: [] });
    assert.deepEqual(helpers, [actor]);
    assert.doesNotMatch(JSON.stringify(settingsPage(data)), /99|never expose|assignment|thankedCountTotal/);
    assert.equal((await users.getUserData(actor))?.thankedCountTotal, 99);
    config.setConfig(G.BOT_FEATURES, []);
    await assert.rejects(applyPreference(holder, actor, room, helper, false));
});
