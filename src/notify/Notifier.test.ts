import assert from "node:assert/strict";
import { test } from "node:test";
import { Notifier } from "./Notifier.js";

/** A method that records what it was given and on what, and answers with a sent message. */
function recorder() {
    const calls: { self: unknown; options: unknown }[] = [];
    const sent = { id: "1400000000000000009" };
    async function record(this: unknown, options: unknown) {
        calls.push({ self: this, options });
        return sent;
    }
    return { calls, sent, record };
}

test("posts exactly what it is given, on the target itself, and gives back what was sent", async () => {
    const options = { content: "<@1> Congratulations!", components: [], allowedMentions: { parse: [] } };

    const onChannel = recorder(), channel = { send: onChannel.record };
    assert.equal(await Notifier.send("status", channel, options), onChannel.sent);
    assert.deepEqual(onChannel.calls, [{ self: channel, options }]);
    assert.equal(onChannel.calls[0].options, options);

    const onMessage = recorder(), message = { reply: onMessage.record };
    assert.equal(await Notifier.reply("autolookup", message, "text"), onMessage.sent);
    assert.deepEqual(onMessage.calls, [{ self: message, options: "text" }]);

    const onWebhook = recorder(), webhook = { send: onWebhook.record };
    const upload = { content: "Here is the schematic.", username: "Someone", threadId: "1400000000000000001" };
    await assert.rejects(Notifier.webhook("upload", webhook, { ...upload, content:"" }), /empty/);
    assert.equal(onWebhook.calls.length,0);
    assert.equal(await Notifier.webhook("upload", webhook, upload), onWebhook.sent);
    assert.deepEqual(onWebhook.calls, [{ self: webhook, options: upload }]);

    const onForum = recorder(), threads = { create: onForum.record };
    const post = { name: "AB1 Thing", message: { content: "Pending..." } };
    assert.equal(await Notifier.forumPost("publish", { threads } as any, post), onForum.sent);
    assert.deepEqual(onForum.calls, [{ self: threads, options: post }]);

    const onForward = recorder(), spam = { forward: onForward.record };
    assert.equal(await Notifier.forward("moderation", spam as any, "1400000000000000002"), onForward.sent);
    assert.deepEqual(onForward.calls, [{ self: spam, options: "1400000000000000002" }]);
});

test("counts each category's posts, and a failed post still fails for its caller", async () => {
    const before = Notifier.counts().get("subscribers") ?? 0;
    await Notifier.send("subscribers", { send: recorder().record }, "x");
    await Notifier.send("subscribers", { send: recorder().record }, "y");
    assert.equal(Notifier.counts().get("subscribers"), before + 2);

    const broken = { send: async (_options: unknown) => { throw new Error("Missing Access"); } };
    await assert.rejects(Notifier.send("status", broken, "z"), /Missing Access/);
});
