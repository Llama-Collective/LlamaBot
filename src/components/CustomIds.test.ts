import assert from "node:assert/strict";
import { test } from "node:test";
import "../testing/nativeStubs.js";
import { CUSTOM_ID_SEPARATOR, CustomIds, splitCustomId, type CustomIdCodec } from "./CustomIds.js";

const USER = "239078039831445503", MESSAGE = "1400000000000000001", TASK = "k3j9x0abc12";

/** Reads a custom id the way Bot dispatches it: split, then the codec of its first segment. */
function read<T>(codec: CustomIdCodec<T>, customId: string): T | null {
    const { id, args } = splitCustomId(customId);
    assert.equal(id, codec.id);
    return codec.read(args);
}

/** The custom id each value is written as today, and that it reads back to the same value. */
function roundTrips<T>(codec: CustomIdCodec<T>, cases: [T, string][]) {
    for (const [value, customId] of cases) {
        assert.equal(codec.write(value), customId);
        assert.deepEqual(read(codec, customId), value);
    }
}

test("ids are unique, contain no separator, and bare ids write themselves", () => {
    const codecs = Object.values(CustomIds) as unknown as CustomIdCodec<unknown>[];
    assert.equal(new Set(codecs.map(codec => codec.id)).size, codecs.length);
    for (const codec of codecs) assert.ok(!codec.id.includes(CUSTOM_ID_SEPARATOR), codec.id);
    const bare = ["add-attachment-button", "add-author-button", "add-image-button", "back-to-category-button", "confirm-authors-button",
        "edit-authors-button", "edit-submission-button", "make-revision-current", "mv-cancel-button", "mv-confirm-button", "publish-button",
        "set-archive-channel-button", "set-attachments-button", "set-tags-button", "skip-attachments-button", "skip-images-button",
        "test-with-crea-button", "set-archive-categories", "set-archive-category-menu", "set-archive-channel-menu", "set-attachments-menu",
        "set-designer-role-menu", "set-editor-roles-menu", "set-endorse-roles-menu", "set-helper-role-menu", "set-images-menu", "set-tags-menu",
        "add-attachment-modal", "add-image-modal", "publish-add-summary-mdl", "set-template-modal"];
    const bareCodecs = codecs.filter(codec => bare.includes(codec.id)) as unknown as CustomIdCodec<void>[];
    assert.equal(bareCodecs.length, bare.length);
    for (const codec of bareCodecs) {
        assert.equal(codec.write(), codec.id);
        // Segments after a bare id were always ignored.
        assert.equal(codec.read(["anything"]), undefined);
        assert.equal(codec.read([]), undefined);
    }
});

test("one-argument ids", () => {
    roundTrips(CustomIds.banUserButton, [[USER, `ban-user-button|${USER}`]]);
    roundTrips(CustomIds.liftTimeoutButton, [[USER, `lift-timeout-button|${USER}`]]);
    roundTrips(CustomIds.notABotButton, [[USER, `not-a-bot-button|${USER}`]]);
    roundTrips(CustomIds.editDictionaryEntryButton, [[MESSAGE, `dictionary-edit-button|${MESSAGE}`]]);
    roundTrips(CustomIds.editFactButton, [["fact-7", "fact-edit-button|fact-7"]]);
    roundTrips(CustomIds.editAuthorButton, [[`discord:${USER}`, `edit-author-btn|discord:${USER}`], ["unknown:Bob", "edit-author-btn|unknown:Bob"]]);
    roundTrips(CustomIds.authorModal, [["", "author-modal|"], [`discord:${USER}`, `author-modal|discord:${USER}`]]);
    roundTrips(CustomIds.dictionaryEditModal, [[MESSAGE, `dictionaryeditmodal|${MESSAGE}`]]);
    roundTrips(CustomIds.editRevisionModal, [[MESSAGE, `edit-revision-modal|${MESSAGE}`]]);
    roundTrips(CustomIds.factEditModal, [["fact-7", "facteditmodal|fact-7"]]);
});

test("flag ids", () => {
    roundTrips(CustomIds.editInfoMultipleButton, [[true, "edit-info-multiple-button|i"], [false, "edit-info-multiple-button|a"]]);
    roundTrips(CustomIds.refreshListButton, [[true, "refresh-list-button|y"], [false, "refresh-list-button|n"]]);
    roundTrips(CustomIds.setAuthorsButton, [[true, "set-authors-button|set"], [false, "set-authors-button|unset"]]);
    roundTrips(CustomIds.setAuthorsMenu, [[true, "set-authors-menu|e"], [false, "set-authors-menu|d"]]);
});

test("attachment ids carry the list, the attachment and the task", () => {
    roundTrips(CustomIds.setDescriptionButton, [
        [{ isImage: true, attachmentId: MESSAGE, taskId: TASK }, `set-desc-btn|i|${MESSAGE}|${TASK}`],
        [{ isImage: false, attachmentId: MESSAGE, taskId: "" }, `set-desc-btn|a|${MESSAGE}|`],
    ]);
    roundTrips(CustomIds.attachmentInfoModal, [
        [{ isImage: false, attachmentId: MESSAGE, taskId: TASK }, `att-info-mdl|a|${MESSAGE}|${TASK}`],
        [{ isImage: true, attachmentId: MESSAGE, taskId: "" }, `att-info-mdl|i|${MESSAGE}|`],
    ]);
    roundTrips(CustomIds.skipDescriptionButton, [
        [{ isImage: true, attachmentId: MESSAGE, taskId: TASK, all: false }, `skip-desc-btn|i|${MESSAGE}|${TASK}|0`],
        [{ isImage: false, attachmentId: MESSAGE, taskId: TASK, all: true }, `skip-desc-btn|a|${MESSAGE}|${TASK}|1`],
    ]);
    roundTrips(CustomIds.fixErrorsButton, [[{ revisionId: MESSAGE, tempId: TASK }, `fix-errors-button|${MESSAGE}|${TASK}`]]);
});

test("global tag ids", () => {
    roundTrips(CustomIds.globalTagSelectMenu, [
        [{ action: "edit", deleteTag: true }, "global-tag-select|edit"],
        [{ action: "remove", deleteTag: true }, "global-tag-select|remove|delete"],
        [{ action: "remove", deleteTag: false }, "global-tag-select|remove|keep"],
    ]);
    roundTrips(CustomIds.globalTagModal, [
        [{ mode: "add", originalName: undefined }, "global-tag-modal|add"],
        [{ mode: "edit", originalName: "Redstone" }, "global-tag-modal|edit|Redstone"],
    ]);
});

test("older formats still on messages in Discord read as they always did", () => {
    // Panels from before 2025-12-28 carry the bare id: authors not set yet.
    assert.equal(read(CustomIds.setAuthorsButton, "set-authors-button"), false);
    // Skip buttons from before 2026-01-24 have no "all" segment: skip one.
    assert.deepEqual(read(CustomIds.skipDescriptionButton, `skip-desc-btn|a|${MESSAGE}|${TASK}`), { isImage: false, attachmentId: MESSAGE, taskId: TASK, all: false });
    // Remove menus from before 2026-01-26 carry no delete mode, or a token in its place: they delete.
    assert.deepEqual(read(CustomIds.globalTagSelectMenu, "global-tag-select|remove"), { action: "remove", deleteTag: true });
    assert.deepEqual(read(CustomIds.globalTagSelectMenu, "global-tag-select|remove|x81kq2"), { action: "remove", deleteTag: true });
    // An empty or missing argument reaches the handler, which answers it as before.
    assert.equal(read(CustomIds.editDictionaryEntryButton, "dictionary-edit-button"), "");
    assert.equal(read(CustomIds.editAuthorButton, "edit-author-btn"), "");
    assert.deepEqual(read(CustomIds.globalTagSelectMenu, "global-tag-select"), { action: "", deleteTag: true });
    assert.deepEqual(read(CustomIds.globalTagModal, "global-tag-modal|edit"), { mode: "edit", originalName: undefined });
    // The final field must retain the whole tag, even if another tag has the same prefix.
    assert.deepEqual(read(CustomIds.globalTagModal, "global-tag-modal|edit|A|B"), { mode: "edit", originalName: "A|B" });
});

test("ids the bot never wrote are refused", () => {
    assert.equal(read(CustomIds.banUserButton, "ban-user-button"), null);
    assert.equal(read(CustomIds.notABotButton, "not-a-bot-button"), null);
    assert.equal(read(CustomIds.fixErrorsButton, `fix-errors-button|${MESSAGE}`), null);
    assert.equal(read(CustomIds.setDescriptionButton, `set-desc-btn|i|${MESSAGE}`), null);
    assert.equal(read(CustomIds.skipDescriptionButton, `skip-desc-btn|i|${MESSAGE}`), null);
    assert.equal(read(CustomIds.attachmentInfoModal, "att-info-mdl|i"), null);
    assert.equal(read(CustomIds.editRevisionModal, "edit-revision-modal"), null);
});

/** The custom id a builder was given. */
function customIdOf(builder: { data: unknown }): string | undefined {
    return (builder.data as { custom_id?: string }).custom_id;
}

test("components write today's custom ids and route by their codec's id", async () => {
    const { getButtons } = await import("./buttons/index.js");
    const { getMenus } = await import("./menus/index.js");
    const { getModals } = await import("./modals/index.js");
    for (const component of [...getButtons(), ...getMenus(), ...getModals()]) {
        assert.equal(component.getID(), component.customId.id);
    }

    const { BanUserButton } = await import("./buttons/BanUserButton.js");
    const { EditAuthorButton } = await import("./buttons/EditAuthorButton.js");
    const { FixErrorsButton } = await import("./buttons/FixErrorsButton.js");
    const { SetDescriptionButton } = await import("./buttons/SetDescriptionButton.js");
    const { SkipDescriptionButton } = await import("./buttons/SkipDescriptionButton.js");
    const { SetAuthorsButton } = await import("./buttons/SetAuthorsButton.js");
    const { RefreshListButton } = await import("./buttons/RefreshListButton.js");
    const { EditInfoMultipleButton } = await import("./buttons/EditInfoMultipleButton.js");
    const { PublishButton } = await import("./buttons/PublishButton.js");
    const { EditDictionaryEntryButton } = await import("./buttons/EditDictionaryEntryButton.js");
    assert.equal(customIdOf(new BanUserButton().getBuilder(USER)), `ban-user-button|${USER}`);
    assert.equal(customIdOf(new EditAuthorButton().getBuilder({ type: "discord-in-guild", id: USER, username: "u", displayName: "U" } as any)), `edit-author-btn|discord:${USER}`);
    assert.equal(customIdOf(new FixErrorsButton().getBuilder({ id: MESSAGE } as any, TASK)), `fix-errors-button|${MESSAGE}|${TASK}`);
    assert.equal(customIdOf(new SetDescriptionButton().getBuilder("a.png", true, MESSAGE, TASK)), `set-desc-btn|i|${MESSAGE}|${TASK}`);
    assert.equal(customIdOf(new SetDescriptionButton().getBuilder("a.litematic", false, MESSAGE, "")), `set-desc-btn|a|${MESSAGE}|`);
    assert.equal(customIdOf(new SkipDescriptionButton().getBuilder(false, MESSAGE, TASK, true)), `skip-desc-btn|a|${MESSAGE}|${TASK}|1`);
    assert.equal(customIdOf(new SetAuthorsButton().getBuilder(false)), "set-authors-button|unset");
    assert.equal(customIdOf(new RefreshListButton().getBuilder(true)), "refresh-list-button|y");
    assert.equal(customIdOf(new EditInfoMultipleButton().getBuilder(false)), "edit-info-multiple-button|a");
    assert.equal(customIdOf(new PublishButton().getBuilder(true)), "publish-button");
    assert.equal(customIdOf(new EditDictionaryEntryButton().getBuilder(MESSAGE, true)), `dictionary-edit-button|${MESSAGE}`);

    const { AuthorModal } = await import("./modals/AuthorModal.js");
    const { AttachmentInfoModal } = await import("./modals/AttachmentInfoModal.js");
    const { GlobalTagModal } = await import("./modals/GlobalTagModal.js");
    const { FactEditModal } = await import("./modals/FactEditModal.js");
    assert.equal(customIdOf(new AuthorModal().getBuilder(1)), "author-modal|");
    assert.equal(customIdOf(new AuthorModal().getBuilder(2, { type: "unknown", username: "Bob" } as any)), "author-modal|unknown:Bob");
    assert.equal(customIdOf(new AttachmentInfoModal().getBuilder(1, "a.png", "", true, MESSAGE, TASK, 1)), `att-info-mdl|i|${MESSAGE}|${TASK}`);
    assert.equal(customIdOf(new GlobalTagModal().getBuilder("add")), "global-tag-modal|add");
    assert.equal(customIdOf(new GlobalTagModal().getBuilder("edit", { name: "Redstone" })), "global-tag-modal|edit|Redstone");
    assert.equal(customIdOf(await new FactEditModal().getBuilder("fact-7", { question: "q", answer: "a", category: "", citations: [] })), "facteditmodal|fact-7");

    const { GlobalTagSelectMenu } = await import("./menus/GlobalTagSelectMenu.js");
    const guildHolder = { beginGlobalTagQueue() { }, getGlobalTagSnapshot: () => [{ name: "Redstone" }] } as any;
    assert.equal(customIdOf(await new GlobalTagSelectMenu().getBuilder(guildHolder, "edit")), "global-tag-select|edit");
    assert.equal(customIdOf(await new GlobalTagSelectMenu().getBuilder(guildHolder, "remove")), "global-tag-select|remove|delete");
    assert.equal(customIdOf(await new GlobalTagSelectMenu().getBuilder(guildHolder, "remove", false)), "global-tag-select|remove|keep");
});
