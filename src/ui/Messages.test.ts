import "../testing/nativeStubs.js";
import assert from "node:assert/strict";
import test from "node:test";
import { EmbedBuilder, MessageFlags, type APIEmbed, type InteractionReplyOptions } from "discord.js";
import { embedChars, splitText } from "../review/MessagePacking.js";
import { embedGroups } from "./Messages.js";
import { privateAnswer } from "../interaction/Reply.js";
import type { GuildHolder } from "../GuildHolder.js";
import type { Revision } from "../submissions/Revision.js";

test("message cuts preserve exact text, links, emoji, whitespace, and never insert hyphens", () => {
    const link = "[Long label with spaces](https://example.invalid/" + "x".repeat(1500) + ")";
    const text = ["a".repeat(1999), "🦙", "b".repeat(1000), link, " ", "🦙".repeat(19030), "\n".repeat(6100), "end"].join("");
    for (const max of [2000, 4000, 4096]) {
        const parts = splitText(text, max);
        assert.equal(parts.join(""), text);
        assert.ok(parts.some((part) => part.includes(link)));
        for (const part of parts) {
            assert.ok(part.length > 0 && part.length <= max);
            assert.doesNotMatch(part, /^[\udc00-\udfff]|[\ud800-\udbff]$/);
        }
    }
    assert.equal(splitText("a".repeat(2000)).length, 1);
    assert.equal(splitText("b".repeat(2001)).length, 2);
    assert.throws(() => splitText("no", 0));
});

test("long embeds split at both individual and combined limits, including fields", () => {
    const title = "A".repeat(256);
    const fields = Array.from({ length: 61 }, (_, i) => ({
        name: String(i),
        value: (String(i) + "🦙").repeat(i % 3 === 0 ? 1030 : 10),
    }));
    const description = "A long body.\n".repeat(2100);
    const many: APIEmbed[] = Array.from({ length: 27 }, () => ({ description: "short" }));
    const groups = embedGroups([{ title, fields, description, footer: { text: "z".repeat(2048) } }, ...many]);
    for (const group of groups) {
        assert.ok(group.length >= 1 && group.length <= 10);
        assert.ok(group.reduce((sum, embed) => sum + embedChars(embed), 0) <= 6000);
        for (const embed of group) {
            assert.ok((embed.description?.length ?? 0) <= 4096);
            assert.ok((embed.fields?.length ?? 0) <= 25);
            assert.ok(embed.fields?.every((f) => f.name.length <= 256 && f.value.length <= 1024) ?? true);
            assert.doesNotThrow(() => new EmbedBuilder(embed).toJSON());
        }
    }
    const flat = groups.flat();
    assert.equal(
        flat
            .slice(0, -many.length)
            .map((embed) => embed.description ?? "")
            .join(""),
        description
    );
    assert.equal(
        flat
            .flatMap((embed) => embed.fields ?? [])
            .map((field) => field.value)
            .join(""),
        fields.map((f) => f.value).join("")
    );
    assert.equal(flat.filter((embed) => embed.description === "short").length, 27);
});

test("multiple private messages keep actions only after the complete decision", async () => {
    const parts: InteractionReplyOptions[] = [];
    const record = async (part: InteractionReplyOptions) => parts.push(part);
    await privateAnswer({ deferred: false, replied: false, reply: record, followUp: record }, "d".repeat(8100), {
        components: [],
        embeds: [{ description: "z".repeat(7000) }],
    });
    assert.equal(parts.length, 5);
    assert.ok(
        parts.every(
            (part, i) =>
                part.flags === MessageFlags.Ephemeral &&
                (part.content?.length ?? 0) <= 2000 &&
                (part.components !== undefined) === (i === parts.length - 1)
        )
    );
    assert.equal(parts.map((part) => part.content).join(""), "d".repeat(8100));
});

test("very long editable Markdown survives the five-field limit without silent tail loss", async () => {
    const { draftInputs, EditRevisionModal } = await import("../components/modals/EditRevisionModal.js");
    const original = "## Details\n" + "line 🦙  abc\n".repeat(7100) + "last";
    let input = original;
    const parts: string[] = [];
    while (input) {
        const { shown, remaining } = draftInputs(input);
        assert.ok(shown.length <= 5 && shown.every((row) => row.length <= 4000));
        parts.push(...shown);
        input = remaining;
    }
    assert.equal(parts.join(""), original);
    const records = new Map<string, unknown>([["retry", original]]);
    const store = {
        getEntry: (id: string) => ({ data: records.get(id) }),
        getNewId: () => "first",
        addEntry: (id: string, value: unknown) => records.set(id, value),
    };
    const holder = { getBot: () => ({ getTempDataStore: () => store }) } as unknown as GuildHolder;
    const modal = new EditRevisionModal().getBuilder(holder, { id: "123" } as Revision, "retry").toJSON();
    assert.equal(modal.components.length, 5);
    assert.ok(modal.custom_id.length <= 100);
    assert.ok((records.get("first") as { remaining: string }).remaining.endsWith("last"));
});
