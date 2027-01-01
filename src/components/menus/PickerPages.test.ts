import "../../testing/nativeStubs.js";
import assert from "node:assert/strict";
import { test } from "node:test";
import { ActionRowBuilder, ComponentType, StringSelectMenuBuilder, StringSelectMenuOptionBuilder } from "discord.js";
import { checkComponents, checkModal, DiscordLimitError } from "../../ui/DiscordLimits.js";
import { button } from "../../ui/Design.js";
import { fakeGuild } from "../../testing/FakeGuild.js";
import { modalFields } from "../../testing/ModalFields.js";
import { selectedPosition } from "../../ui/ModalChoices.js";
import { splitCustomId } from "../CustomIds.js";
import { AuthorType, type Author } from "../../submissions/Author.js";
import type { Submission } from "../../submissions/Submission.js";
import { authorControl, authorIndex, authorPage, removedExtraAuthors } from "../AuthorControls.js";
import { getAuthorKey } from "../../utils/AuthorUtils.js";
import { truncateFileName } from "../../utils/StringUtils.js";
import { choiceMenu, defaultIds, editOptions, fileChoices, menuDestination, optionText, pickerPage } from "./PickerPages.js";

const { SetAuthorsMenu } = await import("./SetAuthorsMenu.js");
const { AuthorModal } = await import("../modals/AuthorModal.js");
const { AddAttachmentModal } = await import("../modals/AddAttachmentModal.js");
const { AddImageModal } = await import("../modals/AddImageModal.js");
const { GlobalTagModal } = await import("../modals/GlobalTagModal.js");
const { EditAuthorButton } = await import("../buttons/EditAuthorButton.js");
const many = <T>(n: number, fn: (i: number) => T) => Array.from({ length: n }, (_, i) => fn(i));

test("category, channel and tag pages offer every choice and keep IDs independent of shortened labels", () => {
    for (const size of [1, 23, 24, 25, 26, 46, 47, 130]) {
        const items = many(size, (i) => String(i + 1)),
            found: string[] = [];
        const category = "100000000000000123";
        for (let page = 0; page < 10; page++) {
            const menu = choiceMenu(
                new StringSelectMenuBuilder().setCustomId("channels").setPlaceholder("x".repeat(150)),
                items,
                (item) => new StringSelectMenuOptionBuilder().setLabel(optionText("X" + "🦙".repeat(150))).setValue(item),
                page,
                category
            );
            checkComponents([new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(menu)], "legacy");
            const data = menu.toJSON();
            let next = false;
            for (const item of data.options) {
                const nav = menuDestination(item.value);
                if (!nav) found.push(item.value);
                else {
                    assert.equal(nav.category, category);
                    assert.ok(Math.abs(nav.page - page) === 1);
                    if (nav.page > page) next = true;
                }
                assert.doesNotMatch(item.label, /[\ud800-\udbff]$/);
            }
            if (!next) break;
        }
        assert.deepEqual(found, items);
    }
    assert.throws(
        () => choiceMenu(new StringSelectMenuBuilder(), [], () => new StringSelectMenuOptionBuilder()),
        DiscordLimitError
    );
    assert.deepEqual(
        defaultIds(["one", "one", "absent", "two"], (id) => id !== "absent"),
        ["one", "two"]
    );
    assert.throws(() => defaultIds(many(26, String), () => true), DiscordLimitError);
});

test("a long file list carries the selected items on each page, including files no longer in history", () => {
    for (const images of [true, false]) {
        const existing = many(images ? 5 : 10, (i) => ({ id: String(i + 1), label: "selected" }));
        const available = many(93, (i) => ({ id: String(i + 2), label: "upload" }));
        const seen = new Set<string>();
        for (let page = 0; page < 10; page++) {
            const group = fileChoices([...available, ...available], existing, images, page);
            assert.deepEqual(group.items.slice(0, existing.length), existing);
            assert.ok(group.items.length <= 25);
            group.items.forEach((file) => seen.add(file.id));
            let next = false;
            for (const button of group.nav) {
                const data = button.toJSON();
                assert.ok("custom_id" in data);
                const target = pickerPage.read(splitCustomId(data.custom_id).args);
                assert.ok(target && target.list === (images ? "images" : "files"));
                next ||= target.page > page;
            }
            if (!next) break;
        }
        assert.equal(seen.size, 94);
        assert.throws(() => fileChoices([], [...existing, { id: "extra", label: "extra" }], images), DiscordLimitError);
    }
    assert.equal(fileChoices([], [], true).items.length, 0);
    assert.throws(() => fileChoices([{ id: "x".repeat(101) }], [], true), DiscordLimitError);
    assert.equal(pickerPage.read(["files", "-1"]), null);
    assert.equal(pickerPage.read(["other", "1"]), null);
    assert.equal(pickerPage.read(["files", "1", "2"]), null);
});

test("long author names and legacy keys address only one person. Editing page two preserves everyone else", async () => {
    const names: Author[] = many(59, (i) => ({ type: AuthorType.Unknown, username: "Sol|" + "a".repeat(200) + i }));
    const users: Author[] = many(57, (i) => ({
        type: AuthorType.DiscordExternal,
        id: String(200000000000000000n + BigInt(i)),
        username: "P" + i,
        iconURL: "",
    }));
    const current = [...users, ...names];
    const holder = fakeGuild();
    const sub = { getConfigManager: () => ({ getConfig: () => current }) } as unknown as Submission;
    for (let page = 0; page < 3; page++) {
        const menu = new SetAuthorsMenu();
        const extra = await menu.getBuilder(holder, sub, true, page);
        const discord = await menu.getBuilder(holder, sub, false, page);
        const parts = [new ActionRowBuilder().addComponents(discord), new ActionRowBuilder().addComponents(extra)];
        checkComponents(parts, "legacy");
        const view = authorPage(current, page);
        assert.equal(view.pages, 3);
        const data = extra.toJSON();
        assert.ok("options" in data);
        const offered = data.options.map((item) => item.value);
        assert.deepEqual(offered, view.extra.map(authorControl));
        const removed = removedExtraAuthors(current, offered, offered.slice(1));
        assert.deepEqual(removed, [names[page * 25]]);
        assert.throws(() => removedExtraAuthors(current, offered, ["fake"]), DiscordLimitError);
    }
    assert.equal(authorIndex(names, authorControl(names[52])), 52);
    assert.throws(() => authorIndex(names, getAuthorKey(names[0]).slice(0, 50)), DiscordLimitError);
    assert.deepEqual(removedExtraAuthors(names, [names[1].username], []), [names[1]]);
    const modal = new AuthorModal().getBuilder(1, names[0]);
    checkModal(modal);
    assert.equal(modal.toJSON().title.length, 45);
    assert.throws(() => new AuthorModal().getBuilder(1, { ...names[0], username: "a".repeat(4001) }), DiscordLimitError);
    checkModal(new GlobalTagModal().getBuilder("edit", { name: "A|B", moderated: true }));
    assert.throws(() => new GlobalTagModal().getBuilder("edit", { name: "z".repeat(21), moderated: true }), DiscordLimitError);
    const pageOne = editOptions("Choose an author", "edit-credits", names, (p) => new EditAuthorButton().getBuilder(p));
    assert.equal(pageOne.components.length, 5);
    checkComponents(pageOne.components, "legacy");
});

test("position menus default to the end on add and the current position on edit", () => {
    const author: Author = { type: AuthorType.Unknown, username: "Lin" };
    for (const [form, total, current] of [
        [new AddImageModal().getBuilder(5), 5, 5],
        [new AddAttachmentModal().getBuilder(10), 10, 10],
        [new AuthorModal().getBuilder(25), 25, 25],
        [new AuthorModal().getBuilder(2, author, 4), 4, 2],
    ] as const) {
        checkModal(form);
        const last = form.toJSON().components.at(-1);
        assert.ok(last?.type === ComponentType.Label && last.component.type === ComponentType.StringSelect);
        const menu = last.component;
        assert.equal(menu.custom_id, "orderInput");
        assert.deepEqual(menu.options.map(option => option.value), many(total, i => String(i + 1)));
        assert.deepEqual(menu.options.filter(option => option.default).map(option => option.value), [String(current)]);
    }
    for (const form of [new AddImageModal(), new AddAttachmentModal(), new AuthorModal()]) {
        const modal = form.getBuilder(1);
        checkModal(modal);
        assert.doesNotMatch(JSON.stringify(modal), /orderInput/);
    }
    assert.equal(selectedPosition(modalFields({}), 1), 1);
    assert.equal(selectedPosition(modalFields({}), 2), undefined);
    const large = new AuthorModal().getBuilder(26, author, 30);
    checkModal(large);
    const last = large.toJSON().components.at(-1);
    assert.ok(last?.type === ComponentType.Label && last.component.type === ComponentType.TextInput);
    assert.equal(last.component.value, "26");
    assert.equal(selectedPosition(modalFields({ orderInput: "30" }), 30), 30);
    for (const invalid of ["0", "2x", "31", ["1", "2"], []]) {
        assert.equal(selectedPosition(modalFields({ orderInput: invalid }), 30), undefined);
    }
});

test("legacy edit buttons share the full selection across pages, preserving labels and suffixes", () => {
    for (const n of [1, 5, 6, 21, 25, 26, 60, 111]) {
        const files = many(n, (i) => "attachment-" + i);
        const all: string[] = [];
        for (let page = 0; page < 10; page++) {
            const result = editOptions("Edit file", "edit-files", files, (v) => button(v, "File"), page);
            checkComponents(result.components, "legacy");
            const controls = result.components.flatMap((row) => row.toJSON().components);
            for (const control of controls)
                if ("custom_id" in control && control.custom_id?.startsWith("attachment-")) all.push(control.custom_id);
            if (!controls.some((c) => "label" in c && c.label === "Next")) break;
        }
        assert.deepEqual(all, files);
    }
    const file = truncateFileName("🦙".repeat(100) + ".crea.zip", 45);
    assert.ok(file.endsWith(".crea.zip") && file.length <= 45);
    assert.doesNotMatch(file, /[\ud800-\udbff]\./);
});
