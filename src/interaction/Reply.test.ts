import assert from "node:assert/strict";
import { test } from "node:test";
import { MessageFlags } from "discord.js";
import { acknowledgeSilently, answerEphemeral } from "./Reply.js";

/** An interaction that records how it was answered. */
function interaction(state: { deferred?: boolean; replied?: boolean; component?: boolean; fromMessage?: boolean; fails?: boolean } = {}) {
    const calls: { method: string; options?: any }[] = [];
    const answer = (method: string) => async (options?: any) => {
        calls.push({ method, options });
        if (state.fails) throw new Error("Unknown interaction");
        if (method === "reply") stub.replied = true;
        if (method === "deferUpdate") stub.deferred = true;
    };
    const stub = {
        deferred: state.deferred ?? false,
        replied: state.replied ?? false,
        reply: answer("reply"),
        followUp: answer("followUp"),
        deferUpdate: answer("deferUpdate"),
        isMessageComponent: () => state.component ?? false,
        isModalSubmit: () => !(state.component ?? false),
        isFromMessage: () => state.fromMessage ?? false,
        calls,
    };
    return stub;
}

test("the first answer is a private reply with mentions off", async () => {
    const i = interaction();
    await answerEphemeral(i as any, "Submission not found");
    assert.deepEqual(i.calls, [{ method: "reply", options: { allowedMentions: { parse: [] }, content: "Submission not found", flags: MessageFlags.Ephemeral } }]);
});

test("after a reply or a deferral, the answer is a follow-up, never a second reply", async () => {
    for (const state of [{ replied: true }, { deferred: true }]) {
        const i = interaction(state);
        await answerEphemeral(i as any, "An error occurred while executing the button.");
        assert.deepEqual(i.calls.map(call => call.method), ["followUp"]);
        assert.equal(i.calls[0].options.flags, MessageFlags.Ephemeral);
    }
});

test("a caller may allow mentions and add components; content and flags stay the helper's", async () => {
    const i = interaction();
    await answerEphemeral(i as any, "hi", { allowedMentions: { users: ["1"] }, components: [] });
    assert.deepEqual(i.calls[0].options, { allowedMentions: { users: ["1"] }, components: [], content: "hi", flags: MessageFlags.Ephemeral });
});

test("a failed answer is logged, not thrown", async () => {
    const i = interaction({ fails: true });
    await answerEphemeral(i as any, "x");
    assert.equal(i.calls.length, 1);
});

test("silent acknowledgement defers an unanswered component or message modal, and nothing else", async () => {
    const component = interaction({ component: true });
    await acknowledgeSilently(component as any);
    assert.deepEqual(component.calls.map(call => call.method), ["deferUpdate"]);

    const answered = interaction({ component: true, replied: true });
    await acknowledgeSilently(answered as any);
    assert.deepEqual(answered.calls, []);

    const modal = interaction({ fromMessage: true });
    await acknowledgeSilently(modal as any);
    assert.deepEqual(modal.calls.map(call => call.method), ["deferUpdate"]);

    const commandModal = interaction({ fromMessage: false });
    await acknowledgeSilently(commandModal as any);
    assert.deepEqual(commandModal.calls, []);
});
