import "../testing/nativeStubs.js";
import { screenText } from "../testing/ScreenText.js";
import test from "node:test";
import assert from "node:assert/strict";
import { ChannelType, MessageFlags, PermissionsBitField, PermissionFlagsBits as P, type GuildMember, type ButtonInteraction } from "discord.js";
import { fakeGuild } from "../testing/FakeGuild.js";
import { GuildConfigs } from "../config/GuildConfigs.js";
import type { Bot } from "../Bot.js";
import { currentJob, detached, findJob, Job, jobSignal, JobStopped, listJobs, withJob } from "./Jobs.js";

const { jobRequest, jobsMessage, StaffJobsButton } = await import("./JobControls.js");
const { LLMQueue } = await import("../llm/LLMQueue.js");
const { LLMRequest } = await import("../llm/LLMRequest.js");
const { LLMResponseStatus } = await import("../llm/LLMResponseStatus.js");

test("the job parser requires explicit controls independently of model intent", () => {
    for (const query of ["what jobs are currently running?", "jobs", "show active jobs", "what are you working on", "list all jobs", "are there any active jobs?", "what jobs are you running right now?"]) {
        assert.deepEqual(jobRequest(query), { action: "list" }, query);
    }
    assert.deepEqual(jobRequest("show my jobs"), { action: "mine" });
    assert.deepEqual(jobRequest("stop job #j23a2590"), { action: "stop", id: "J23A2590" });
    assert.deepEqual(jobRequest("cancel my import"), { action: "stop", id: "import" });
    assert.deepEqual(jobRequest("status of job J23A2590"), { action: "status", id: "J23A2590" });
    for (const query of ["don't cancel job J23A2590", "cancel all", "would this cancel J23A2590", "stop J23A2590 and publish"]) {
        assert.equal(jobRequest(query), null);
    }
});

test("one job per operation, shared cancellation and separate guilds, including detached hooks", async () => {
    const a = fakeGuild(), b = fakeGuild();
    await assert.rejects(withJob(a, { kind: "Import", owner: "staff" }, async parent => {
        parent.progress("Scanning", 2, 20);
        assert.equal(listJobs(a)[0], parent);
        assert.equal(findJob(b, parent.id), undefined);
        assert.equal(detached(() => currentJob(a)), undefined);
        await withJob(a, { kind: "Child model" }, async nested => {
            assert.equal(nested, parent);
            const signal = jobSignal(a, 5000);
            assert.match(nested.stop(), /Stopping/);
            assert.ok(signal.aborted);
            nested.checkpoint();
        });
    }), JobStopped);
    assert.equal(listJobs(a).length, 0);
    assert.equal(listJobs(a, true)[0].status, "cancelled");
    assert.equal(listJobs(b, true).length, 0);
});

test("stopping during a change finishes that post, prevents another and cleans up waiting jobs", async () => {
    const holder = fakeGuild();
    let committed = 0;
    await assert.rejects(withJob(holder, { kind: "Import" }, async job => {
        await job.commit(async () => {
            assert.match(job.stop(), /after the current change/);
            job.checkpoint();
            assert.equal(jobSignal(holder, 1000).aborted, false);
            committed++;
        });
        await job.commit(async () => { committed++; });
    }), JobStopped);
    assert.equal(committed, 1);
    const job = new Job(holder, { kind: "Clarification" });
    job.wait("Waiting for owner", () => { committed++; });
    job.stop();
    job.stop();
    assert.equal(committed, 2);
    assert.equal(job.status, "cancelled");
    await withJob(holder, { kind: "Publishing", atomic: true }, async transaction => {
        assert.match(transaction.stop(), /cannot be interrupted/);
        assert.equal(transaction.signal.aborted, false);
    });
});

test("an extraction can be removed while waiting without cancelling another guild's running work", async () => {
    const holder = fakeGuild();
    const queue = new LLMQueue({} as Bot);
    let finish!: () => void;
    const held = new Promise<void>(resolve => { finish = resolve; });
    Object.assign(queue, { processRequest: async () => { await held; return { result: { description: "ready" } }; } });
    const prompt = { validateInput: () => true, generatePrompt: () => "title" };
    const a = new Job(holder, { kind: "First draft" }), b = new Job(fakeGuild(), { kind: "First draft" });
    const first = queue.addRequest(new LLMRequest(1, prompt, {}, a));
    const next = queue.addRequest(new LLMRequest(1, prompt, {}, b));
    assert.equal(a.status, "working");
    assert.equal(b.status, "queued");
    const cancelled = assert.rejects(next.getResponse(), JobStopped);
    b.stop();
    await cancelled;
    assert.equal(next.getStatus(), LLMResponseStatus.Cancelled);
    finish();
    assert.equal((await first.getResponse()).result.description, "ready");
    assert.equal(a.status, "completed");
    assert.equal(b.status, "cancelled");
});

test("job labels and stop buttons stay private, respect channel access, and recheck staff roles on click", async () => {
    const holder = fakeGuild(["staffAssistant"]);
    holder.getConfigManager().setConfig(GuildConfigs.EDITOR_ROLE_IDS, ["editors"]);
    const roles = new Set(["editors"]);
    const member = { id: "staff", user: { id: "staff", bot: false }, permissions: new PermissionsBitField(), roles: { cache: roles } } as unknown as GuildMember;
    Object.assign(holder, { getGuild: () => ({
        members: { fetch: async () => member },
        channels: { fetch: async (id: string) => ({
            type: ChannelType.GuildText, guildId: holder.getGuildId(), isThread: () => false,
            permissionsFor: () => new PermissionsBitField(id === "hidden" ? 0n : P.ViewChannel | P.ReadMessageHistory),
        }) },
    }) });
    const own = new Job(holder, { kind: "Mine", channel: "open", owner: member.id });
    const other = new Job(holder, { kind: "Other", owner: "other" });
    new Job(holder, { kind: "Restricted", channel: "hidden" });
    new Job(holder, { kind: "Admin", admin: true });
    const screen = await jobsMessage(holder, member, "list", 1);
    const text = JSON.stringify(screen);
    assert.doesNotMatch(text, /Restricted|Admin/);
    assert.match(text, /Other/);
    assert.ok(text.includes("cancel:" + own.id));
    assert.ok(!text.includes("cancel:" + other.id));
    const button = new StaffJobsButton();
    const replies: string[] = [];
    const interaction = {
        message: { flags: { has: (flag: number) => flag === MessageFlags.Ephemeral } }, user: member.user,
        deferUpdate: async () => {}, editReply: async (message: unknown) => replies.push(screenText(message)),
    } as unknown as ButtonInteraction;
    await button.execute(holder, interaction, "cancel:" + other.id);
    assert.equal(other.signal.aborted, false);
    roles.clear();
    await button.execute(holder, interaction, "cancel:" + own.id);
    assert.equal(own.signal.aborted, false);
    assert.match(replies.at(-1)!, /current staff/);
    roles.add("editors");
    await button.execute(holder, interaction, "cancel:" + own.id);
    assert.equal(own.signal.aborted, true);
});

test("an interrupted provider response remains cancelled and cannot trigger a fallback first draft", async () => {
    const holder = fakeGuild();
    const queue = new LLMQueue({} as Bot);
    const prompt = { validateInput: () => true, generatePrompt: () => "title" };
    const job = new Job(holder, { kind: "First draft" });
    Object.assign(queue, { processRequest: async () => {
        job.stop();
        throw new Error("Provider aborted the HTTP request");
    } });
    const future = queue.addRequest(new LLMRequest(1, prompt, {}, job));
    await assert.rejects(future.getResponse(), JobStopped);
    assert.equal(future.getStatus(), LLMResponseStatus.Cancelled);
    await assert.rejects(future.getResponse(), JobStopped);
    assert.equal(job.status, "cancelled");
});

test("a staff retry keeps its parent job through the model and draft write", async () => {
    const holder = fakeGuild();
    const queue = new LLMQueue({} as Bot);
    const prompt = { validateInput: () => true, generatePrompt: () => "draft" };
    Object.assign(queue, { processRequest: async () => ({ result: { description: "generated" } }) });
    await withJob(holder, { kind: "Retry", owner: "editor" }, async job => {
        const future = queue.addRequest(new LLMRequest(1, prompt, {}, job, false));
        assert.equal((await future.getResponse()).result.description, "generated");
        assert.equal(listJobs(holder)[0].info.owner, "editor");
        assert.equal(job.active, true);
        job.stop();
        await assert.rejects(job.commit(async () => assert.fail("Should not save")), JobStopped);
    });
    assert.equal(listJobs(holder).length, 0);
});

test("a cancelled extraction is safe to inspect after it has already settled", async () => {
    const queue = new LLMQueue({} as Bot);
    const prompt = { validateInput: () => true, generatePrompt: () => "title" };
    const job = new Job(fakeGuild(), { kind: "First draft" });
    Object.assign(queue, { processRequest: async () => { job.stop(); throw new JobStopped(); } });
    const result = queue.addRequest(new LLMRequest(1, prompt, {}, job));
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(result.getStatus(), LLMResponseStatus.Cancelled);
    await assert.rejects(result.getResponse(), JobStopped);
});

test("late and concurrent readers receive the same extraction failure and the queue keeps running", async t => {
    const queue = new LLMQueue({} as Bot);
    const prompt = { validateInput: () => true, generatePrompt: () => "title" };
    let attempted = false;
    t.mock.method(console, "error", () => {});
    Object.assign(queue, { processRequest: async () => {
        if (!attempted) { attempted = true; throw null; }
        return { result: { description: "second" } };
    } });
    const first = queue.addRequest(new LLMRequest(1, prompt, {}));
    const second = queue.addRequest(new LLMRequest(1, prompt, {}));
    const failures = await Promise.allSettled([first.getResponse(), first.getResponse()]);
    assert.equal((await second.getResponse()).result.description, "second");
    assert.ok(first.getError() instanceof Error);
    assert.ok(failures.every(f => f.status === "rejected" && f.reason === first.getError()));
    await assert.rejects(first.getResponse(), error => error === first.getError());
    assert.equal(first.getStatus(), LLMResponseStatus.Error);
});
