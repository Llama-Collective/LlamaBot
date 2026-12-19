import "../testing/nativeStubs.js";
import assert from "node:assert/strict";
import { test } from "node:test";
import { ChannelType, MessageType, type Message } from "discord.js";
import { explicitlyMentions } from "./ChatStart.js";
import { fakeGuild } from "../testing/FakeGuild.js";
import { GuildConfigs } from "../config/GuildConfigs.js";

const BOT = "400000000000000009";
const ROLE = "500000000000000009";

test("a real user or bot role mention works anywhere in the message, outside quotes and code", () => {
    assert.equal(explicitlyMentions(`<@${BOT}> what is a sorter`, BOT), true);
    assert.equal(explicitlyMentions(`hey <@!${BOT}>`, BOT), true);
    assert.equal(explicitlyMentions(`<@&${ROLE}> help`, BOT, ROLE), true);
    assert.equal(explicitlyMentions(`<@&${ROLE}> help`, BOT, null), false);
    assert.equal(explicitlyMentions(`> <@${BOT}> hello\nHelp <@!${BOT}> please`, BOT), true);
    for (const text of [
        "thanks",
        "<@400000000000000001> look",
        "> <@" + BOT + ">",
        "`<@" + BOT + ">`",
        "\\<@" + BOT + ">",
        "```\n<@&" + ROLE + ">\n```",
        ">>> a quote\n<@" + BOT + ">",
    ]) {
        assert.equal(explicitlyMentions(text, BOT, ROLE), false, text);
    }
});

test("reply-only Discord pings cannot start a conversation, even in a configured chat channel with quietBot off", async () => {
    const { ChatService } = await import("./ChatService.js");
    for (const quiet of [true, false]) {
        const holder = fakeGuild(quiet ? ["quietBot"] : []);
        holder.getConfigManager().setConfig(GuildConfigs.CONVERSATIONAL_LLM_CHANNEL, "here");
        holder.getConfigManager().setConfig(GuildConfigs.CONVERSATIONAL_LLM_ENABLED, true);
        let starts = 0;
        Object.assign(holder, {
            getBot: () => ({
                client: { user: { id: BOT } },
                models: {
                    client: () => {
                        starts++;
                        return null;
                    },
                },
            }),
        });
        const chat = new ChatService(holder, {} as never);
        const send = (content: string, id: string) =>
            chat.handleMessage({
                content,
                author: { id: "member" },
                type: MessageType.Reply,
                reference: { messageId: "message" },
                guild: { members: { me: { roles: { botRole: { id: ROLE } } } } },
                channel: { id, type: ChannelType.GuildText },
                mentions: { has: () => true, repliedUser: { id: BOT } },
            } as unknown as Message);
        for (const id of ["here", "elsewhere"]) {
            await send("See the message above", id);
            await send("> <@" + BOT + "> quoted", id);
        }
        assert.equal(starts, 0);
        await send("<@" + BOT + "> can you explain this?", "here");
        assert.equal(starts, 1);
    }
});
