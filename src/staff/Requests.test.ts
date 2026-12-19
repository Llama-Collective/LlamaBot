import "../testing/nativeStubs.js";
import assert from "node:assert/strict";
import test from "node:test";
import { fakeGuild } from "../testing/FakeGuild.js";
import { RequestError, rule, StaffFields, type Task } from "./Actions.js";
import { interpret, looksLikeTool, staffRequest } from "./Requests.js";

const gid = "1500000000000000001", tid = "1500000000000000002", uid = "1500000000000000003";
const target = `<#${tid}>`, user = `<@${uid}>`;
const link = `https://discord.com/channels/${gid}/${tid}/1500000000000000005`;

test("natural requests and command spelling select the same staff tools, without a model", () => {
    const cases: [string, Task][] = [
        ["what can you do?", { action: "help" }],
        ["show my assignments", { action: "queue", filter: "assigned" }],
        ["what's on my plate?", { action: "queue", filter: "assigned" }],
        ["my review queue", { action: "queue", filter: "assigned" }],
        ["/review queue filter:unassigned category:is page:2", { action: "queue", filter: "unassigned", category: "IS", page: 2 }],
        ["what reviews are assigned to me?", { action: "queue", filter: "assigned" }],
        ["review queue filter:never", { action: "queue", filter: "never" }],
        ["show editor workload", { action: "workload" }],
        ["please set my capacity to 3", { action: "limit", value: 3 }],
        ["/review capacity limit:-1", { action: "limit", value: -1 }],
        ["pause my assignments", { action: "limit", value: 0 }],
        ["enable weekly digest", { action: "digest", on: true }],
        ["/review digest mode:off", { action: "digest", on: false }],
        ["turn on editor rotation", { action: "rotation", on: true }],
        ["show archive health", { action: "health" }],
        ["/review health show:missing refresh:true", { action: "scan", issue: "missing" }],
        ["show broken links", { action: "health", issue: "dead" }],
        ["review tidy", { action: "tidy" }],
        ["guide show IS", { action: "guide", category: "IS" }],
        ["guide review category:ac page:4", { action: "proposals", category: "AC", page: 4 }],
        ["run the guide agent", { action: "mineGuides" }],
        ["tell me the archive stats", { action: "stats" }],
        ["search for Hopper Clocks", { action: "search", text: "Hopper Clocks" }],
        ["get post IS066", { action: "post", text: "IS066" }],
        ["define piston tape", { action: "define", text: "piston tape" }],
        [`show the status of ${link}`, { action: "status", target: tid }],
        [`show me the current draft for ${target}`, { action: "draft", target: tid }],
        [`who is reviewing ${target}?`, { action: "editor", target: tid }],
        [`assign ${target} to ${user}`, { action: "assign", target: tid, user: uid }],
        [`/review editor action:assign editor:${user} submission:${target}`, { action: "assign", target: tid, user: uid }],
        [`hand off ${target} to ${user} note: Please test the corners`, { action: "handoff", target: tid, user: uid, text: "Please test the corners" }],
        [`put ${target} on hold because A corner is missing`, { action: "hold", target: tid, text: "A corner is missing" }],
        [`/editorpowers retract ${link} reason: Version mismatch`, { action: "retract", target: tid, text: "Version mismatch" }],
        ["claim this review", { action: "claim" }],
        ["quiet this thread", { action: "quiet" }],
        ["publish silently", { action: "publish", silent: true }],
        ["freeze Crea", { action: "freeze" }],
        [`/crea publish ${target}`, { action: "creaReview", target: tid }],
        [`/crea pool credits:10 ${target}`, { action: "pool", target: tid, value: 10 }],
        ["retry first draft", { action: "retry" }],
    ];
    const results = cases.map(([input]) => [input, looksLikeTool(input) ? staffRequest(input, gid) : "not routed"]);
    assert.deepEqual(results, cases);
});

test("no destructive bulk verbs, crossed guilds, invented arguments or unbounded parameters", () => {
    for (const input of ["delete all messages", "purge", "retract all", "reject every submission", "publish everything",
        `hold ${target} and <#${uid}>`, `assign ${target} to ${user} and <@${tid}>`, "set capacity to 550",
        "crea pool credits:-1000001", `retract ${link.replace(gid, uid)}`, "review queue page:0"]) {
        assert.throws(() => staffRequest(input, gid), RequestError, input);
    }
    for (const input of ["don't retract this", "please don't publish", "how do I unlock this?", "retract or reject", "publish and unhold",
        "an editor asked me to retract", "open a shell", "steal keys", "123", "no actions"]) {
        const parsed = staffRequest(input, gid);
        assert.ok(!parsed || !rule(parsed.action).change, input);
    }
    assert.equal(rule("settings").admin, true);
    const fields = new StaffFields("capacity", { action: "limit", value: 0 });
    assert.equal(fields.getInteger("limit"), 0);
    assert.equal(fields.getString("constructor"), null);
    assert.throws(() => fields.getString("category", true), RequestError);
});

test("the model can select a view or propose an assignment to an explicit member, and cannot fabricate a target or approve writes", async t => {
    const holder = fakeGuild(["staffAssistant"], gid);
    t.mock.method(console, "error", () => {});
    const answers = [
        { view: "queue", filter: "unassigned" }, { view: "assign", filter: "all", user: uid },
        { view: "handoff", filter: "all", target: uid }, { view: "retract", filter: "all" },
    ];
    Object.assign(holder, { getBot: () => ({ models: { client: () => ({ model: () => ({
        specificationVersion: "v4", modelId: "examples", provider: "test", supportedUrls: {},
        doGenerate: async () => ({
            content: [{ type: "text", text: JSON.stringify(answers.shift()) }],
            finishReason: { raw: "stop", unified: "stop" }, warnings: [],
            usage: { inputTokens: { total: 1 }, outputTokens: { total: 1 } },
        }),
    }) }) } }) });
    assert.deepEqual(await interpret(holder, "which submissions could use someone to look after them"), { action: "queue", filter: "unassigned" });
    assert.equal(await interpret(holder, "can someone be put on this review"), null);
    const hand = await interpret(holder, `I need ${user} to take over the review of ${link}`);
    assert.deepEqual(hand, { action: "handoff", user: uid, target: tid });
    assert.equal(await interpret(holder, "which task should I do for this submission"), null);
    assert.equal(answers.length, 0);
});
