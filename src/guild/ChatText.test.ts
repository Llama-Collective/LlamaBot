import assert from "node:assert/strict";
import { test } from "node:test";
import { asksToBeIgnored, cleanChatResponse, groupEmbedsByLength, prepareHistoryContent } from "./ChatText.js";

test("!ignore and !i skip a message, in any case, as whole words", () => {
    assert.equal(asksToBeIgnored("hey bot !ignore this"), true);
    assert.equal(asksToBeIgnored("!I"), true);
    assert.equal(asksToBeIgnored("!important"), false);
    assert.equal(asksToBeIgnored("hello"), false);
});

test("history keeps link text only and is cut at 1000 characters", () => {
    assert.equal(prepareHistoryContent("see [the post](https://example.com/a) now"), "see the post now");
    assert.equal(prepareHistoryContent("y".repeat(1000)), "y".repeat(1000));
    assert.equal(prepareHistoryContent("y".repeat(1001)), "y".repeat(1000) + "... (truncated)");
});

test("answers lose mass mentions, echoed speaker prefixes and citation lists", () => {
    assert.equal(cleanChatResponse("[3] <@123> said: hi @everyone and @here"), "hi everyone and here");
    assert.equal(cleanChatResponse("<@!42> replied to [1]: ok"), "ok");
    assert.equal(cleanChatResponse("It works. Citations: 1,2"), "It works.");
});

test("embeds are grouped in order, a new group starting when the total would pass the limit", () => {
    const e = (length: number) => ({ length });
    const groups = groupEmbedsByLength([e(3000), e(1500), e(1000), e(6000)], 5000);
    assert.deepEqual(groups.map(g => g.map(x => x.length)), [[3000, 1500], [1000], [6000]]);
    assert.deepEqual(groupEmbedsByLength([]), []);
});
