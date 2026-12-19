import assert from "node:assert/strict";
import { test } from "node:test";
import { BotStateConfigs } from "../features/BotState.js";
import { fakeGuild } from "../testing/FakeGuild.js";
import { routeNotice, THREAD_DAILY_CAP } from "./NoticePolicy.js";
import type { NoticeCategory } from "./Notifier.js";

const EVERY: NoticeCategory[] = ["panel", "status", "assignment", "subscribers", "revision", "crea", "activity", "upload", "upload-prompt", "review-change", "review-hold", "publish", "archive-log", "comments", "autolookup", "chat", "thanks", "moderation", "dictionary", "command-output", "import", "move-convo", "digest"];

test("with quietBot off everything is posted and nothing is counted", () => {
    const guild = fakeGuild([]);
    for (const category of EVERY) assert.equal(routeNotice(guild, category, "200000000000000001"), "post", category);
    assert.equal(guild.getBotState().getConfig(BotStateConfigs.NOTICE_COUNTS), null);
});

test("a quiet archive drops what the panel and DMs carry, and keeps the owner's exceptions", () => {
    const guild = fakeGuild(["quietBot"]);
    for (const category of ["status", "assignment", "activity", "comments", "thanks"] as NoticeCategory[]) {
        assert.equal(routeNotice(guild, category, "200000000000000002"), "drop", category);
    }
    for (const category of ["panel", "subscribers", "autolookup", "publish", "archive-log"] as NoticeCategory[]) {
        assert.equal(routeNotice(guild, category, "200000000000000003"), "post", category);
    }
});

test("past the daily cap a thread's posts are dropped and counted as defects; the exceptions are not capped", () => {
    const guild = fakeGuild(["quietBot"], "100000000000000777");
    const thread = "200000000000000004";
    for (let i = 0; i < THREAD_DAILY_CAP; i++) assert.equal(routeNotice(guild, "revision", thread), "post");
    assert.equal(routeNotice(guild, "revision", thread), "drop");
    assert.equal(routeNotice(guild, "subscribers", thread), "post");
    assert.equal(routeNotice(guild, "autolookup", thread), "post");
    const counts = guild.getBotState().getConfig(BotStateConfigs.NOTICE_COUNTS);
    assert.ok(counts);
    assert.equal(counts.current.threads[thread], THREAD_DAILY_CAP + 2);
    assert.equal(counts.current.capped, 1);
    assert.equal(counts.current.categories.revision, THREAD_DAILY_CAP);
    assert.equal(routeNotice(guild, "review-change", thread), "post");
    assert.equal(routeNotice(guild, "review-change", thread, true), "drop");
    assert.equal(routeNotice(guild, "review-hold", thread), "post");
    assert.equal(routeNotice(guild, "review-hold", thread, true), "drop");
});

test("a thread an editor quietened keeps only the panel and the archive's own posts", () => {
    const guild = fakeGuild(["quietBot"]);
    assert.equal(routeNotice(guild, "subscribers", "200000000000000005", true), "drop");
    assert.equal(routeNotice(guild, "autolookup", "200000000000000005", true), "drop");
    assert.equal(routeNotice(guild, "upload-prompt", "200000000000000005", true), "drop");
    assert.equal(routeNotice(guild, "panel", "200000000000000005", true), "post");
});
