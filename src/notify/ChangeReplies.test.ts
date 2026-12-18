import assert from "node:assert/strict";
import { test } from "node:test";
import { MessageFlags } from "discord.js";
import { fakeGuild } from "../testing/FakeGuild.js";
import { changeDefer, changeReply, postActivity, suppressesEmbeds } from "./ChangeReplies.js";

type Sent = { to: "channel" | "reply" | "followUp"; options: unknown };

function fakes(sent: Sent[]) {
    const interaction = {
        deferred: false,
        replied: false,
        reply: async (options: unknown) => { sent.push({ to: "reply", options }); },
        followUp: async (options: unknown) => { sent.push({ to: "followUp", options }); },
    };
    const channel = { id: "200000000000000010", send: async (options: unknown) => { sent.push({ to: "channel", options }); } };
    return { interaction, channel };
}

test("with quietBot off the reply is exactly the caller's and the line is posted in the thread", async () => {
    const guild = fakeGuild([]);
    const options = { content: "<@1> added author: A" };
    assert.equal(changeReply(guild, options), options);
    assert.equal(changeReply(guild, "x"), "x");
    assert.deepEqual(changeDefer(guild), {});
    const sent: Sent[] = [];
    const { interaction, channel } = fakes(sent);
    await postActivity(guild, interaction, channel, { content: "<@1> added author: A" });
    assert.deepEqual(sent, [{ to: "channel", options: { content: "<@1> added author: A" } }]);
});

test("with quietBot on the same words go only to the person who acted, mentioning nobody", async () => {
    const guild = fakeGuild(["quietBot"]);
    assert.deepEqual(changeReply(guild, "<@1> x"), { content: "<@1> x", flags: [MessageFlags.Ephemeral], allowedMentions: { parse: [] } });
    const kept = changeReply(guild, { content: "y", flags: [MessageFlags.SuppressEmbeds, MessageFlags.SuppressNotifications] });
    assert.deepEqual(typeof kept === "string" ? null : kept.flags, [MessageFlags.Ephemeral, MessageFlags.SuppressEmbeds]);
    assert.deepEqual(changeDefer(guild), { flags: MessageFlags.Ephemeral });
    const sent: Sent[] = [];
    const { interaction, channel } = fakes(sent);
    await postActivity(guild, interaction, channel, { content: "<@1> added author: A" });
    assert.equal(sent.length, 1);
    assert.equal(sent[0].to, "reply");
    assert.equal((sent[0].options as { content: string }).content, "<@1> added author: A");
    assert.equal((sent[0].options as { flags: unknown }).flags, MessageFlags.Ephemeral);
});

test("embed suppression is read from every way callers write flags", () => {
    assert.equal(suppressesEmbeds(undefined), false);
    assert.equal(suppressesEmbeds(MessageFlags.SuppressEmbeds), true);
    assert.equal(suppressesEmbeds([MessageFlags.SuppressNotifications]), false);
    assert.equal(suppressesEmbeds(["SuppressEmbeds"]), true);
    assert.equal(suppressesEmbeds(MessageFlags.SuppressEmbeds | MessageFlags.SuppressNotifications), true);
});
