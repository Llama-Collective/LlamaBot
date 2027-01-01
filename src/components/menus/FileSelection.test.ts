import "../../testing/nativeStubs.js";
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { ComponentType, ModalBuilder, type ButtonInteraction, type ModalSubmitInteraction, type StringSelectMenuInteraction } from "discord.js";
import { checkModal } from "../../ui/DiscordLimits.js";
import { fakeGuild } from "../../testing/FakeGuild.js";
import { modalFields } from "../../testing/ModalFields.js";
import { ConfigManager } from "../../config/ConfigManager.js";
import { AttachmentSource, type Attachment } from "../../submissions/Attachment.js";
import { AuthorType } from "../../submissions/Author.js";
import { SubmissionConfigs as C } from "../../submissions/SubmissionConfigs.js";
import { TempDataStore } from "../../utils/TempDataStore.js";

const { SetImagesMenu } = await import("./SetImagesMenu.js");
const { SetAttachmentsMenu } = await import("./SetAttachmentsMenu.js");
const { AttachmentInfoModal } = await import("../modals/AttachmentInfoModal.js");
const { SkipDescriptionButton } = await import("../buttons/SkipDescriptionButton.js");
const { SetDescriptionButton } = await import("../buttons/SetDescriptionButton.js");

function fixture(t: TestContext, isImage: boolean) {
    const holder = fakeGuild(["panel"]);
    const config = new ConfigManager("picker-never-written.json");
    const key = isImage ? C.IMAGES : C.ATTACHMENTS;
    const store = new TempDataStore();
    t.after(() => { if (store.intervalId) clearInterval(store.intervalId); });
    const available: Attachment[] = ["1", "2", "3"].map(id => ({
        id, name: id + (isImage ? ".png" : ".txt"), description: "", timestamp: 1,
        contentType: isImage ? "image/png" : "text/plain", url: `https://cdn.discordapp.com/attachments/10/${id}/file`,
        canDownload: true, author: { type: AuthorType.Unknown, username: "Tester" }, source: AttachmentSource.MessageAttachment,
    }));
    const responses: unknown[] = [];
    const processed = t.mock.fn(async (files: Attachment[]) => { config.setConfig(key, files); return files; });
    const sub = {
        getId: () => "thread", getConfigManager: () => config, getGuildHolder: () => holder,
        getAttachments: async () => available, clearAttachmentsCache: () => {},
        processImages: processed, processAttachments: processed, getProcessedImagesFolder: () => ".", getAttachmentFolder: () => ".",
        save: async () => {}, statusUpdated: async () => {}, checkReview: () => {},
    };
    Object.assign(holder, {
        getSubmissionsManager: () => ({ getSubmission: async () => sub }),
        getBot: () => ({ getTempDataStore: () => store }),
    });
    const answer = async (message: unknown) => { responses.push(message); };
    const interaction = {
        user: { id: "member" }, member: {}, memberPermissions: { has: () => true }, channelId: "thread",
        inCachedGuild: () => true, inGuild: () => true, isFromMessage: () => true,
        isRepliable: () => true, isButton: () => false, isStringSelectMenu: () => false, deferred: true, replied: true,
        reply: answer, followUp: answer, editReply: answer, update: answer, showModal: answer, deferUpdate: async () => {},
        fields: modalFields({ nameInput: "Changed", orderInput: ["1"], descriptionInput: "Text" }),
    };
    const menu = isImage ? new SetImagesMenu() : new SetAttachmentsMenu();
    const pick = (values = ["1", "2"], original: Attachment[] = []) => menu.execute(holder, {
        ...interaction, values, component: menu.getBuilder(available, original).toJSON(),
    } as unknown as StringSelectMenuInteraction);
    const args = (attachmentId = "1") => ({ isImage, taskId: [...store.entries.keys()][0], attachmentId });
    const skip = (attachmentId = "1", all = true) => new SkipDescriptionButton().execute(
        holder, interaction as unknown as ButtonInteraction, { ...args(attachmentId), all });
    const edit = () => new AttachmentInfoModal().execute(holder, interaction as unknown as ModalSubmitInteraction, args());
    const open = (taskId = args().taskId) => new SetDescriptionButton().execute(holder,
        interaction as unknown as ButtonInteraction, { ...args(), taskId });
    return { key, config, available, responses, pick, skip, edit, open, processed, store, interaction };
}

for (const images of [true, false]) {
    const kind = images ? "image" : "file";
    test(`the ${kind} details form offers every selected position and applies a move only once`, async t => {
        const f = fixture(t, images);
        await f.pick();
        await f.open();
        const modal = f.responses.at(-1);
        assert.ok(modal instanceof ModalBuilder);
        checkModal(modal);
        const field = modal.toJSON().components.at(-1);
        assert.ok(field?.type === ComponentType.Label && field.component.type === ComponentType.StringSelect);
        assert.equal(field.component.custom_id, "orderInput");
        assert.deepEqual(field.component.options.map(option => [option.value, option.default]), [["1", true], ["2", false]]);
        const fields = (position: string) => modalFields({ nameInput: "Changed", orderInput: [position], descriptionInput: "Text" });
        f.interaction.fields = fields("3");
        await f.edit();
        assert.match(JSON.stringify(f.responses.at(-1)), /position is unavailable/);
        f.interaction.fields = fields("2");
        await f.edit();
        await f.skip("2");
        assert.deepEqual(f.config.getConfig(f.key)?.map(file => file.id), ["2", "1"]);
        assert.equal(f.processed.mock.callCount(), 1);
    });

    test(`editing an unfinished ${kind} selection leaves the picker cache intact and advances one prompt`, async t => {
        const f = fixture(t, images);
        await f.pick();
        await f.edit();
        assert.equal(f.available[0].description, "");
        assert.equal(f.config.getConfig(f.key), null);
        await f.skip("1"); // late Skip all from the first prompt
        assert.equal(f.processed.mock.callCount(), 0);
        await f.skip("2");
        assert.equal(f.processed.mock.callCount(), 1);
        assert.deepEqual(f.config.getConfig(f.key)?.map(file => file.description), ["Text", ""]);
        assert.equal(f.store.entries.size, 0);
    });

    test(`a stale ${kind} picker cannot silently drop another editor’s selection`, async t => {
        const f = fixture(t, images);
        f.config.setConfig(f.key, [f.available[2]]);
        await f.pick();
        assert.equal(f.store.entries.size, 0);
        assert.match(JSON.stringify(f.responses.at(-1)), /changed|reopen/i);
        assert.equal(f.processed.mock.callCount(), 0);
    });

    test(`a newer ${kind} choice survives an old detail form and Skip all`, async t => {
        const f = fixture(t, images);
        await f.pick();
        f.config.setConfig(f.key, [f.available[2]]);
        for (const action of [f.open, f.edit, f.skip]) {
            await action();
            assert.match(JSON.stringify(f.responses.at(-1)), /changed|reopen|expired/i);
            assert.equal(f.processed.mock.callCount(), 0);
            assert.deepEqual(f.config.getConfig(f.key), [f.available[2]]);
        }
    });
}

test("submitting an empty image selection answers a previously unanswered checklist item", async t => {
    const f = fixture(t, true);
    await f.pick([]);
    assert.deepEqual(f.config.getConfig(f.key), []);
});

test("a failed prompt update can be retried with the original description button", async t => {
    const f = fixture(t, false);
    await f.pick();
    const update = t.mock.method(f.interaction, "update", async () => { throw new Error("disconnected"); });
    await assert.rejects(f.edit(), /disconnected/);
    update.mock.restore();
    assert.equal([...f.store.entries.values()][0].data.toAsk[0]?.id, "1");
    await f.edit();
    await f.skip("2");
    assert.equal(f.processed.mock.callCount(), 1);
    assert.deepEqual(f.config.getConfig(f.key)?.map(file => file.description), ["Text", ""]);
});

test("expired prompts are rejected even between cleanup ticks", async t => {
    const f = fixture(t, true);
    await f.pick();
    for (const entry of f.store.entries.values()) entry.expiresAt = Date.now();
    await f.skip();
    assert.equal(f.processed.mock.callCount(), 0);
    assert.equal(f.store.entries.size, 0);
});

test("an older edit form cannot revert new details on the same file", async t => {
    const f = fixture(t, false);
    const file = { ...f.available[0], canDownload: false };
    f.config.setConfig(f.key, [file]);
    await f.open("");
    const updated = { ...file, description: "Updated from another form" };
    f.config.setConfig(f.key, [updated]);
    await f.edit();
    assert.deepEqual(f.config.getConfig(f.key), [updated]);
    assert.match(JSON.stringify(f.responses.at(-1)), /changed|expired/i);
});
