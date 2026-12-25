import assert from "node:assert/strict";
import { test } from "node:test";
import { withSubmission } from "./SubmissionGuard.js";

const THREAD = "1400000000000000001";

function guildHolder(submissions: Record<string, object>) {
    return { getSubmissionsManager: () => ({ getSubmission: async (id: string) => submissions[id] ?? null }) } as any;
}

function interaction(channelId: string | null, state: { deferred?: boolean } = {}) {
    const answers: { method: string; content: string }[] = [];
    return {
        channelId,
        deferred: state.deferred ?? false,
        replied: false,
        reply: async (options: { content: string }) => { answers.push({ method: "reply", content: options.content }); },
        followUp: async (options: { content: string }) => { answers.push({ method: "followUp", content: options.content }); },
        answers,
    };
}

const submission = { id: THREAD };
const allow = () => true, deny = () => false;

test("gives the submission when the person may act on it, and says nothing", async () => {
    const i = interaction(THREAD);
    assert.equal(await withSubmission(guildHolder({ [THREAD]: submission }), i as any, allow), submission);
    assert.equal(await withSubmission(guildHolder({ [THREAD]: submission }), i as any, null), submission);
    assert.deepEqual(i.answers, []);
});

test("answers with today's wording and gives null", async () => {
    const cases: [ReturnType<typeof interaction>, object, (() => boolean) | null, string][] = [
        [interaction(null), {}, allow, "Submission ID not found"],
        [interaction(THREAD), {}, allow, "Submission not found"],
        [interaction(THREAD), { [THREAD]: submission }, deny, "You do not have permission to use this!"],
    ];
    for (const [i, submissions, permission, text] of cases) {
        assert.equal(await withSubmission(guildHolder(submissions as Record<string, object>), i as any, permission), null);
        assert.deepEqual(i.answers, [{ method: "reply", content: text }]);
    }
});

test("a handler's own wording replaces the default", async () => {
    const missing = interaction(THREAD), denied = interaction(THREAD);
    const wording = { notFound: "You can only use this command in a submission channel.", denied: "You do not have permission to use this command!" };
    assert.equal(await withSubmission(guildHolder({}), missing as any, allow, wording), null);
    assert.equal(await withSubmission(guildHolder({ [THREAD]: submission }), denied as any, deny, wording), null);
    assert.deepEqual([missing.answers[0].content, denied.answers[0].content], [wording.notFound, wording.denied]);
});

test("the permission check sees the interaction and the submission", async () => {
    const i = interaction(THREAD);
    let seen: unknown[] = [];
    await withSubmission(guildHolder({ [THREAD]: submission }), i as any, (who, what) => { seen = [who, what]; return true; });
    assert.deepEqual(seen, [i, submission]);
});

test("a deferred interaction is answered with a follow-up", async () => {
    const i = interaction(THREAD, { deferred: true });
    assert.equal(await withSubmission(guildHolder({}), i as any, allow), null);
    assert.deepEqual(i.answers, [{ method: "followUp", content: "Submission not found" }]);
});
