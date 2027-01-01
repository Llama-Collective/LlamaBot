import assert from "node:assert/strict";
import { test } from "node:test";
import type { Message } from "discord.js";
import type { Bot } from "../../Bot.js";
import { AttachmentSource } from "../../submissions/Attachment.js";
import { AuthorType } from "../../submissions/Author.js";
import { filterImages } from "./AttachmentKinds.js";
import { getAttachmentsFromMessage, getAttachmentsFromText } from "./AttachmentSources.js";
import { refreshAttachments } from "./Download.js";

const author = { type: AuthorType.Unknown as const, username: "Tester" };
const extract = (text: string) => getAttachmentsFromText(text, [], 123, author);
const raw = "https://cdn.discordapp.com/attachments/1/2/world.zip";

test("an incomplete Discord link cannot break the file picker for later uploads", () => {
    const media = "https://media.discordapp.net/attachments/8/9/diagram.png?ex=123&is=456&hm=test&";
    const files = extract([
        "https://cdn.discordapp.com/attachments/",
        "https://cdn.discordapp.com/attachments/1/2",
        "https://cdn.discordapp.com/attachments/1/2/",
        "https://www.mediafire.com/file/",
        "- World: " + raw + "#section",
        "Image: " + media,
    ].join("\n"));
    assert.deepEqual(files.map(file => [file.id, file.name, file.description, file.url]), [
        ["2", "world.zip", "World", raw + "#section"],
        ["9", "diagram.png", "Image", media],
    ]);
});

test("sentence punctuation stays out of image selections and comment downloads", () => {
    const image = "https://cdn.discordapp.com/attachments/1/2/map(1).png";
    const signed = "https://media.discordapp.net/attachments/1/3/side.jpg?ex=1&is=2&hm=3";
    for (const text of [`See [map](${image}).`, `See ${image}.`]) {
        const files = filterImages(extract(`${text} Also [side](${signed}).`));
        assert.deepEqual(files.map(file => [file.name, file.url]), [["map(1).png", image], ["side.jpg", signed]]);
    }
});

test("a video keeps its start time and has the same ID across short and watch links", () => {
    const files = extract([
        "https://youtu.be/a_B-1xyz234?si=tracking&t=21",
        "https://www.youtube.com/watch?v=a_B-1xyz234",
        "https://www.youtube.com/watch?list=playlist",
        "https://youtu.be/?si=tracking",
    ].join(" "));
    assert.deepEqual(files.map(file => [file.id, file.url]), [["a_B-1xyz234", "https://youtu.be/a_B-1xyz234?t=21"]]);
});

test("a shared MediaFire link without a filename still has a usable label", () => {
    const files = extract("https://www.mediafire.com/folder/abc123?share=1 https://www.mediafire.com/file/xyz9/test.zip/file");
    assert.deepEqual(files.map(file => [file.id, file.name]), [["abc123", "MediaFire folder abc123"], ["xyz9", "test.zip"]]);
});

test("a direct or forwarded upload takes precedence over a copy of its link", () => {
    const attachments = new Map([["2", { id: "2", name: "world.zip", url: raw, size: 20, description: "Real upload" }]]);
    for (const forwarded of [false, true]) {
        const message = {
            content: raw, author: { id: "me", username: "A", displayAvatarURL: () => "" },
            createdTimestamp: 456, attachments: forwarded ? new Map() : attachments,
            messageSnapshots: forwarded ? new Map([["copy", { content: raw, attachments }]]) : new Map(),
        } as unknown as Message;
        const files = getAttachmentsFromMessage(message, extract(raw));
        assert.deepEqual(files.map(f => [f.id, f.source, f.description, f.size]), [["2", AttachmentSource.MessageAttachment, "Real upload", 20]]);
        assert.equal(files[0].author.username, "A");
    }
});

test("every use of a repeated expired Discord URL receives its refreshed link, in order", async () => {
    const other = "https://media.discordapp.net/attachments/1/3/pic.png";
    const fresh = raw + "?ex=ffffffffff&is=abc&hm=def";
    const link = "https://example.org/another";
    const requests: string[][] = [];
    const bot = { client: { rest: { post: async (_path: string, { body }: { body: { attachment_urls: string[] } }) => {
        requests.push(body.attachment_urls);
        return { refreshed_urls: [{ original: other, refreshed: other + "?new" }, { original: raw, refreshed: fresh }] };
    } } } } as unknown as Bot;
    assert.deepEqual(await refreshAttachments([raw, link, fresh, raw, other], bot), [fresh, link, fresh, fresh, other + "?new"]);
    assert.deepEqual(requests, [[raw, other]]);
});
