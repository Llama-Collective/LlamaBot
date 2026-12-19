import "../testing/nativeStubs.js";
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Message } from "discord.js";
import { ConfigManager } from "../config/ConfigManager.js";
import { fakeGuild } from "../testing/FakeGuild.js";
import type { Submission } from "./Submission.js";
import { SubmissionConfigs as C } from "./SubmissionConfigs.js";
import { SubmissionStatus } from "./SubmissionStatus.js";

const { refreshViewedPanel } = await import("./SubmissionPanel.js");

test("More upgrades only the stored open checklist, once, without re-posting or transitioning the submission", async () => {
    const holder = fakeGuild();
    const cfg = new ConfigManager("panel-never-written.json");
    const client = { user: { id: "bot" } };
    Object.assign(holder, { getBot: () => ({ client, getCreaGrantKey: () => null }) });
    const thread = {
        id: "thread",
        guildId: holder.getGuildId(),
        ownerId: "creator",
        isThread: () => true,
        isDMBased: () => false,
        permissionsFor: () => ({ has: () => false }),
    };
    const sub = {
        getGuildHolder: () => holder,
        getConfigManager: () => cfg,
        getId: () => thread.id,
        getSubmissionChannel: async () => thread,
        getRevisionsManager: () => ({ getCurrentRevision: () => null }),
        areEndorsersRequired: () => false,
        isPublishable: () => false,
        statusUpdated: async () => assert.fail("must not trigger a status change"),
        save: async () => assert.fail("must not rewrite the original submission"),
    } as unknown as Submission;
    const sent: unknown[] = [];
    const current = {
        id: "pinned",
        client,
        author: { id: "bot" },
        guildId: thread.guildId,
        channel: thread,
        channelId: thread.id,
        embeds: [{ description: "Old layout" }],
        edit: async (payload: unknown) => sent.push(payload),
    };
    cfg.setConfig(C.STATUS_MESSAGE_ID, current.id);
    const extras = { headline: null, parts: [] };
    const refresh = (partial = {}) => refreshViewedPanel(sub, { ...current, ...partial } as unknown as Message, extras);
    for (const change of [
        { id: "other" },
        { author: { id: "someone" } },
        { guildId: "elsewhere" },
        { channelId: "other" },
        { webhookId: "other" },
        { channel: { ...thread, archived: true } },
        { channel: { ...thread, locked: true } },
    ])
        await refresh(change);
    cfg.setConfig(C.STATUS, SubmissionStatus.ACCEPTED);
    await refresh();
    assert.equal(sent.length, 0);
    cfg.setConfig(C.STATUS, SubmissionStatus.NEW);
    await refresh();
    assert.equal(sent.length, 1);
    const message = JSON.parse(JSON.stringify(sent[0]));
    assert.equal(message.embeds[0].title, "Who designed this?");
    assert.deepEqual(message.allowedMentions.parse, []);
    await refresh({ embeds: message.embeds });
    assert.equal(sent.length, 1);
});
