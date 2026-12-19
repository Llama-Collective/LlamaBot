import assert from "node:assert/strict";
import { test } from "node:test";
import { Readable } from "node:stream";
import { AttachmentBuilder, EmbedBuilder, MessageFlags, type APIEmbed } from "discord.js";
import { checkedEdit, checkThread, outbound, singleMessage } from "./Outbound.js";
import { DiscordLimitError } from "./DiscordLimits.js";
import { button, buttons, page } from "./Design.js";
import { embedChars } from "../review/MessagePacking.js";
import { Notifier } from "../notify/Notifier.js";

test("normalization never restores an oversized whitespace tail or sends a blank message", async () => {
    const body = "word" + " ".repeat(6000);
    const [part] = await outbound(body, "split");
    assert.ok(typeof part === "object" && part.content?.trim() === "word" && part.content.length <= 2000);
    await assert.rejects(outbound(body, "exact"), DiscordLimitError);
    await assert.rejects(outbound("  ", "split"), DiscordLimitError);
    await assert.rejects(outbound({ embeds: [{ url: "javascript:void(0)", description: " " }] }, "split"), DiscordLimitError);
    assert.deepEqual(await checkedEdit({ components: [], embeds: [], content: null }), {
        components: [],
        embeds: [],
        content: null,
    });
    const v2 = await page({ title: "Dashboard" });
    await assert.rejects(outbound({ ...v2, content: "not allowed" }, "split"), DiscordLimitError);
    await assert.rejects(outbound({ ...v2, embeds: [{ description: "no" }] }, "split"), DiscordLimitError);
});

test("large posts split at aggregate and individual boundaries, with controls, files and permitted pings once", async () => {
    const fields = Array.from({ length: 26 }, (_, i) => ({ name: "n".repeat(299), value: String(i) + "a".repeat(1800) }));
    const embeds: APIEmbed[] = [
        {
            title: "x".repeat(260),
            author: { name: "x".repeat(300) },
            description: "z".repeat(6000),
            fields,
            footer: { text: "y".repeat(3000) },
            image: { url: "javascript:void(0)" },
        },
    ];
    const content = "a🦙".repeat(16000);
    const action = buttons(button("okay", "Choose"));
    const parts = await outbound(
        {
            content,
            embeds,
            components: [action],
            flags: [MessageFlags.Ephemeral],
            allowedMentions: { parse: [], users: ["15"] },
            files: [new AttachmentBuilder(Buffer.from("test"), { name: "test.txt" })],
        },
        "split"
    );
    assert.ok(parts.length > 10);
    let text = "";
    for (const [i, part] of parts.entries()) {
        assert.ok(typeof part === "object");
        assert.deepEqual(part.flags, [MessageFlags.Ephemeral]);
        const final = i === parts.length - 1;
        assert.equal(!!part.components, final);
        assert.equal(!!part.files, final);
        assert.equal(!!part.allowedMentions?.users?.length, final);
        assert.ok((part.content?.length ?? 0) <= 2000);
        text += part.content ?? "";
        const group = (part.embeds ?? []) as APIEmbed[];
        assert.ok(group.length <= 10);
        assert.ok(group.reduce((total, e) => total + embedChars(e), 0) <= 6000);
        for (const e of group) {
            assert.ok((e.fields?.length ?? 0) <= 25);
            assert.doesNotThrow(() => new EmbedBuilder(e).toJSON());
            assert.equal(e.image, undefined);
        }
    }
    assert.equal(text, content);
    const exact = { content: "a".repeat(2001), components: [action] };
    await assert.rejects(singleMessage(exact, true), DiscordLimitError);
});

test("one-ID edits attach a full text copy without leaking display-only media links or losing controls", async () => {
    const preview = "https://example.invalid/archives/preview.png?p=sample";
    const value = "first " + "a".repeat(2200) + " end";
    const msg = await checkedEdit({ content: "ok" });
    assert.equal(msg.content, "ok");
    const single = await singleMessage({
        content: value,
        components: [buttons(button("go", "Go"))],
        embeds: [{ title: "Hello", thumbnail: { url: preview } }],
        files: [new AttachmentBuilder(Buffer.from("existing"), { name: "full-text.md" })],
    });
    assert.ok(typeof single === "object");
    assert.ok(single.content!.length <= 2000);
    assert.equal(single.components?.length, 1);
    const file = single.files![1] as AttachmentBuilder;
    assert.equal(file.name, "full-text-2.md");
    assert.equal(file.attachment.toString(), value + "\n\nHello");
    assert.doesNotMatch(JSON.stringify(single), /preview\.png/);
    assert.deepEqual(single.allowedMentions, { parse: [], repliedUser: false });
});

test("count retained attachments, byte limits including multipart overhead and files resolved from streams", async () => {
    const ten = Array.from({ length: 10 }, (_, i) => ({ name: `${i}.bin`, attachment: Buffer.alloc(10) }));
    const originals: unknown[] = [];
    const data = await singleMessage({ files: ten, attachments: originals }, false, 10);
    assert.ok(typeof data === "object");
    assert.notEqual(data.attachments, originals);
    await assert.rejects(singleMessage({ files: ten, attachments: [{ id: "1" }] }), DiscordLimitError);
    await assert.rejects(singleMessage({ files: ten }, false, 9), DiscordLimitError);
    await assert.rejects(singleMessage({ files: ["package.json"] }, false, 2), DiscordLimitError);
    const at = (bytes: number) => ({
        name: "upload.zip",
        attachment: "https://cdn.discordapp.com/attachments/1/2/upload.zip",
        size: bytes,
    });
    await assert.rejects(singleMessage({ files: [at(20 * 1024 ** 2 + 1)] }), DiscordLimitError);
    await assert.rejects(singleMessage({ files: [at(15 * 1024 ** 2), at(10 * 1024 ** 2)] }), /25 MiB/);
    await singleMessage({ files: [at(12 * 1024 ** 2), at(12 * 1024 ** 2)] });
    const checked = await singleMessage({
        files: [{ name: "data.txt", attachment: Readable.from([Buffer.from("hello")]), description: "x".repeat(1025) }],
    });
    assert.ok(typeof checked === "object");
    const upload = checked.files![0] as AttachmentBuilder;
    assert.equal(upload.attachment.toString(), "hello");
    assert.ok(upload.description!.length <= 1024);
});

test("representability is checked before a post, an edit, or a split response makes any request", async () => {
    const calls: unknown[] = [];
    const send = async (body: unknown) => {
        calls.push(body);
    };
    await assert.rejects(
        Notifier.send(
            "command-output",
            { send },
            { content: "a".repeat(3000), components: [buttons(button("1", "A"), button("1", "B"))] }
        ),
        DiscordLimitError
    );
    await assert.rejects(
        Notifier.send(
            "command-output",
            { send },
            { content: "a".repeat(3000), files: Array.from({ length: 11 }, () => Buffer.from("x")) }
        ),
        DiscordLimitError
    );
    await assert.rejects(Notifier.send("publish", { send }, "a".repeat(2200)), DiscordLimitError);
    await assert.rejects(
        Notifier.send(
            "command-output",
            { send },
            { content: "mention", allowedMentions: { users: Array.from({ length: 101 }, (_, i) => String(i)) } }
        ),
        DiscordLimitError
    );
    await assert.rejects(Notifier.webhook("upload", { send }, { content: "test", username: "h".repeat(81) }), DiscordLimitError);
    for (const invalid of [
        () => checkThread("x".repeat(101)),
        () => checkThread("x", ["1", "2", "3", "4", "5", "6"]),
        () => checkThread("x", ["1", "1"]),
    ])
        assert.throws(invalid, DiscordLimitError);
    assert.equal(calls.length, 0);
    checkThread("x".repeat(100), ["1", "2", "3", "4", "5"]);
    await Notifier.send("command-output", { send }, "X".repeat(2010));
    assert.equal(calls.length, 2);
});
