import "../testing/nativeStubs.js";
import assert from "node:assert/strict";
import { test } from "node:test";
import { MessageType, type Message } from "discord.js";
import { ConfigManager } from "../config/ConfigManager.js";
import type { Submission } from "../submissions/Submission.js";
import { SubmissionConfigs as C } from "../submissions/SubmissionConfigs.js";
import type { FeedbackItem } from "../submissions/SubmissionState.js";
import { fakeGuild } from "../testing/FakeGuild.js";

const { feedbackText, runFeedbackBatch } = await import("./FeedbackList.js");
const { dismissOldBotRequests } = await import("./FeedbackAccess.js");
const { publicFeedback } = await import("./FeedbackDisplay.js");

const bot = "150000000000000011", role = "150000000000000012";
const author = "150000000000000013", room = "150000000000000014";
function chat(id: string, content: string, props: object = {}): Message {
    return {
        content, author: { id: author }, client: { user: { id: bot } }, guild: { members: { me: { roles: { botRole: { id: role } } } } },
        id, channelId: room, type: MessageType.Reply, mentions: { repliedUser: { id: bot } }, ...props,
    } as unknown as Message;
}

function fixture(messages: Message[]) {
    const holder = fakeGuild(["submissionAgent"]);
    const cfg = new ConfigManager("feedback-sources-never-written.json");
    let saves = 0;
    const thread = { id: room, ownerId: author, messages: {
        fetch: async ({ message }: { message?: string }) => message ? messages.find(row => row.id === message) : messages,
    } };
    const sub = {
        getId: () => room, getGuildHolder: () => holder, getConfigManager: () => cfg,
        getSubmissionChannel: async () => thread, getRevisionsManager: () => ({ getDraft: async () => null }),
        save: async () => { saves++; }, run: (work: () => Promise<void>) => work(),
    } as unknown as Submission;
    Object.assign(holder, { getSubmissionsManager: () => ({ getSubmission: async () => sub }) });
    return { cfg, sub, saves: () => saves };
}
const question: FeedbackItem = {
    id: "first", messageId: "150000000000000015", authorId: author, text: "Can the lever move?",
    at: 1, kind: "question", state: "open", source: "agent", addressedTo: "reviewers",
};

test("the feedback batch skips requests by mention, advances once without calling a model and keeps ordinary replies", async () => {
    const requests = [chat("1", `<@${bot}> shorten my description`), chat("2", `please <@!${bot}> check feedback`), chat("3", `<@&${role}> test this`)];
    for (const message of requests) assert.equal(feedbackText(message), undefined);
    const f = fixture(requests);
    await runFeedbackBatch(f.sub);
    assert.equal(f.cfg.getConfig(C.LABELLED_UNTIL), "3");
    assert.deepEqual(f.cfg.getConfig(C.FEEDBACK), []);
    assert.equal(f.saves(), 1);
    for (const value of ["Can the lever move?", `<@${author}> can we try the other side?`, `> <@${bot}> caption\nDoes that work?`]) {
        assert.equal(feedbackText(chat("4", value)), value);
    }
    assert.equal(feedbackText(chat("5", "!ignore my comment")), undefined);
    assert.equal(feedbackText(chat("6", "||hidden|| try this")), "[spoiler] try this");
});

test("opening More retires only verified old bot requests and preserves manual decisions, edits and reports", async () => {
    const request = `<@${bot}> please shorten this sentence`;
    const f = fixture([chat("0", request), chat("1", request), chat("2", request), chat("3", request), chat("4", request),
        chat("5", request, { editedTimestamp: 123 }), chat("6", "A real question?")]);
    const cases: Partial<FeedbackItem>[] = [{}, { source: "person" }, { correctedBy: author }, { report: true }, {}, {}, {}, {}];
    f.cfg.setConfig(C.FEEDBACK, cases.map((props, n) => ({ ...question, id: String(n), messageId: String(n), ...props })));
    f.cfg.setConfig(C.MESSAGE_LABELS, { "4": { label: "feedback", by: author } });
    assert.ok(await dismissOldBotRequests(f.sub));
    assert.equal(await dismissOldBotRequests(f.sub), false);
    assert.equal(f.saves(), 1);
    const items = f.cfg.getConfig(C.FEEDBACK);
    assert.equal(items[0].state, "dismissed");
    assert.ok(items.slice(1).every(item => item.state === "open"));
    assert.equal(f.cfg.getConfig(C.MESSAGE_LABELS)["4"].by, author);
});

test("the feedback tool links the selected message directly without exposing reports, spoilers or link parameters", () => {
    const line = publicFeedback({ ...question, text: "Can the lever move? ||private|| https://example.test/?token=link" }, role, room);
    assert.ok(line.includes(`https://discord.com/channels/${role}/${room}/${question.messageId}`));
    assert.doesNotMatch(line, /private|token|example/);
    assert.doesNotMatch(publicFeedback({ ...question, report: true }, role, room), /lever|https/);
});
