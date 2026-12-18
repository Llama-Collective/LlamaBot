import assert from "node:assert/strict";
import { test } from "node:test";
import { explicitlyMentions, quietChatStarts } from "./ChatStart.js";

const BOT = "400000000000000009";
const ROLE = "500000000000000009";

test("an explicit mention of the bot or its role starts the chat AI", () => {
    assert.equal(explicitlyMentions(`<@${BOT}> what is a sorter`, BOT), true);
    assert.equal(explicitlyMentions(`hey <@!${BOT}>`, BOT), true);
    assert.equal(explicitlyMentions(`<@&${ROLE}> help`, BOT, ROLE), true);
    assert.equal(explicitlyMentions(`<@&${ROLE}> help`, BOT, null), false);
});

test("a reply to the bot without a written mention does not, nor a mention of someone else", () => {
    assert.equal(quietChatStarts(false, "thanks, that worked", BOT), false);
    assert.equal(quietChatStarts(false, "<@400000000000000001> look", BOT), false);
    assert.equal(quietChatStarts(false, `<@${BOT}>`, ""), false);
});

test("the channel an admin configured for chat keeps answering every message", () => {
    assert.equal(quietChatStarts(true, "hello", BOT), true);
});
