import "../testing/nativeStubs.js";
import assert from "node:assert/strict";
import test from "node:test";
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
const { EditorMenu } = await import("../review/AssignmentControls.js");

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
        const channel = {
            ownerId: "owner", permissionsFor: (member: { id: string }) => ({ has: () => member.id !== "inaccessible" }),
        };
        const queue = new WorkQueue();
        const submission = {
            getId: () => id, getConfigManager: () => fields, getGuildHolder: () => holder,
            getSubmissionChannel: async () => channel, save: async () => {},
            run: queue.run.bind(queue),
        } as unknown as Submission;
        submissions.set(id, submission);
        return { submission, fields, owner: () => fields.getConfig(SubmissionConfigs.ASSIGNED_EDITOR) };
    }
    return { holder, config, rotation, members, review, sent };
}

const auto = { action: "automatic", by: "bot" } as const;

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
