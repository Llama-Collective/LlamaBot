import assert from "node:assert/strict";
import { test } from "node:test";
import { MessageFlags, type ApplicationCommandOptionChoiceData } from "discord.js";
import { autocompleteChoices, checkedInteraction, explainLimit } from "./CheckedInteraction.js";
import { answerEphemeral } from "./Reply.js";
import { button, buttons } from "../ui/Design.js";
import { DiscordLimitError } from "../ui/DiscordLimits.js";
import type { OutboundMessage } from "../ui/Outbound.js";

function recorder() {
    const calls: { method: string; value: unknown }[] = [];
    const receiver = (method: string) =>
        async function (this: unknown, value: unknown) {
            assert.equal(this, target);
            calls.push({ method, value });
            return calls.length;
        };
    const target = {
        replied: false,
        deferred: false,
        attachmentSizeLimit: 8192,
        reply: receiver("reply"),
        followUp: receiver("followUp"),
        update: receiver("update"),
        editReply: receiver("editReply"),
        showModal: receiver("modal"),
        respond: receiver("respond"),
        inGuild: receiver("inGuild"),
    };
    return { calls, target, interaction: checkedInteraction(target) };
}

test("the checked interaction retains the receiver, initial response, private visibility and one set of actions", async () => {
    const { calls, target, interaction } = recorder();
    const content = "x".repeat(4100);
    const response = await interaction.reply({
        content,
        flags: [MessageFlags.Ephemeral],
        components: [buttons(button("yes", "Save"))],
    });
    assert.equal(response, 1);
    assert.deepEqual(
        calls.map((c) => c.method),
        ["reply", "followUp", "followUp"]
    );
    for (const [index, call] of calls.entries()) {
        const value = call.value as Exclude<OutboundMessage, string>;
        assert.deepEqual(value.flags, [MessageFlags.Ephemeral]);
        assert.equal(!!value.components, index === 2);
    }
    target.replied = true;
    assert.equal(interaction.replied, true);
    await interaction.inGuild(undefined);
    await interaction.editReply({ content });
    await interaction.update({ components: [] });
    assert.deepEqual(
        calls.slice(3).map((c) => c.method),
        ["inGuild", "editReply", "update"]
    );
    assert.match(JSON.stringify(calls[4].value), /full-text\.md/);
});

test("over-limit payloads make no request and get a safe private explanation before or after acknowledgment", async () => {
    const { calls, target, interaction } = recorder();
    target.attachmentSizeLimit = 1024;
    await assert.rejects(interaction.reply({ content: "sensitive".repeat(500), files: [Buffer.alloc(1025)] }), DiscordLimitError);
    await assert.rejects(
        interaction.showModal({ title: "z".repeat(46), components: [], custom_id: "message" }),
        DiscordLimitError
    );
    assert.equal(calls.length, 0);
    await answerEphemeral(interaction, "private data".repeat(900), {
        components: [buttons(button("a", "One"), button("a", "Two"))],
    });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].method, "reply");
    assert.doesNotMatch(JSON.stringify(calls), /private data|sensitive/);
    assert.equal(await explainLimit(interaction, new RangeError("other")), false);
    target.deferred = true;
    assert.equal(await explainLimit(interaction, new DiscordLimitError("Choose fewer items.")), true);
    assert.equal(calls[1].method, "followUp");
    for (const call of calls) assert.equal((call.value as { flags: number }).flags, MessageFlags.Ephemeral);
});

test("autocomplete keeps at most 25 whole values with distinct keys, bounded labels and valid numbers", async () => {
    const raw: ApplicationCommandOptionChoiceData[] = [
        { name: " ", value: 0 },
        { name: "invalid", value: "a".repeat(101) },
        { name: "invalid", value: Infinity },
        ...Array.from({ length: 80 }, (_, i) => ({ value: String(i % 50), name: "🦙".repeat(100) })),
    ];
    const found = autocompleteChoices(raw);
    assert.equal(found.length, 25);
    assert.equal(new Set(found.map((c) => c.value)).size, 25);
    for (const item of found) {
        assert.ok(item.name.length <= 100);
        assert.doesNotMatch(item.name, /[\ud800-\udbff]…/);
    }
    const { interaction, calls } = recorder();
    await interaction.respond(raw);
    assert.deepEqual(calls[0].value, found);
});
