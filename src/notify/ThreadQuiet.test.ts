import assert from "node:assert/strict";
import { test } from "node:test";
import "../testing/nativeStubs.js";
import { ConfigManager } from "../config/ConfigManager.js";
import type { Submission } from "../submissions/Submission.js";
import { fakeGuild } from "../testing/FakeGuild.js";

const { SubmissionConfigs } = await import("../submissions/SubmissionConfigs.js");
const { isChannelQuiet, isThreadQuiet } = await import("./ThreadQuiet.js");
const { routeNotice } = await import("./NoticePolicy.js");

function fakeSubmission(features: Parameters<typeof fakeGuild>[0], quiet: boolean): Submission {
    const config = new ConfigManager("fake-submission-never-written.json");
    config.setConfig(SubmissionConfigs.QUIET, quiet);
    const guild = fakeGuild(features);
    return { getGuildHolder: () => guild, getConfigManager: () => config } as unknown as Submission;
}

test("a thread an editor quietened is quiet only where quietBot is on", () => {
    assert.equal(isThreadQuiet(fakeSubmission(["quietBot"], true)), true);
    assert.equal(isThreadQuiet(fakeSubmission(["quietBot"], false)), false);
    assert.equal(isThreadQuiet(fakeSubmission([], true)), false);
});

test("with quietBot off no submission is looked up for a channel", async () => {
    // The fake guild has no submissions manager: a lookup would throw.
    assert.equal(await isChannelQuiet(fakeGuild([]), "200000000000000020"), false);
});

test("in a quiet thread the exceptions are dropped too; the panel stays", () => {
    const submission = fakeSubmission(["quietBot"], true);
    const guild = submission.getGuildHolder();
    for (const category of ["subscribers", "autolookup", "crea", "revision"] as const) {
        assert.equal(routeNotice(guild, category, "200000000000000021", isThreadQuiet(submission)), "drop", category);
    }
    assert.equal(routeNotice(guild, "panel", "200000000000000021", isThreadQuiet(submission)), "post");
});
