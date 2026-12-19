import "../testing/nativeStubs.js";
import assert from "node:assert/strict";
import test from "node:test";
import type { ButtonInteraction } from "discord.js";
import { ConfigManager } from "../config/ConfigManager.js";
import { fakeGuild } from "../testing/FakeGuild.js";
import { WorkQueue } from "../utils/WorkQueue.js";

const { SubmissionConfigs } = await import("../submissions/SubmissionConfigs.js");
const { FeedbackActionButton } = await import("./FeedbackView.js");

test("a correction completes inside the dispatcher queue and updates the panel once", { timeout: 1000 }, async () => {
    const holder = fakeGuild(["submissionAgent", "panel"]);
    const queue = new WorkQueue();
    const config = new ConfigManager("unused.json");
    config.setConfig(SubmissionConfigs.FEEDBACK, [{
        id: "issue", kind: "feedback", text: "Check overflow", authorId: "author", messageId: "1",
        at: 0, addressedTo: "author", state: "open", source: "person",
    }]);
    let redraws = 0;
    const submission = {
        getId: () => "thread",
        getGuildHolder: () => holder, getConfigManager: () => config,
        run: queue.run.bind(queue), save: async () => {}, statusUpdated: async () => { redraws++; },
    };
    Object.assign(holder, { getSubmissionsManager: () => ({ getSubmission: async () => submission }) });
    const interaction = {
        user: { id: "reviewer" }, channelId: "thread", inCachedGuild: () => true, inGuild: () => true,
        member: {}, memberPermissions: { has: () => true }, update: async () => {},
    } as unknown as ButtonInteraction;
    await queue.run(() => new FeedbackActionButton().execute(holder, interaction, { action: "resolve", id: "issue" }));
    assert.equal(config.getConfig(SubmissionConfigs.FEEDBACK)[0].state, "resolved");
    assert.equal(redraws, 1);
});
