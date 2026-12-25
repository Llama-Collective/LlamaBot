import assert from "node:assert/strict";
import { test } from "node:test";
import { ButtonStyle, ComponentType as T, TextInputStyle } from "discord.js";
import { checkComponents, checkModal, DiscordLimitError, editableText } from "./DiscordLimits.js";
import { buttons, button, page, sectionPages } from "./Design.js";
import { bare, one } from "../components/CustomIds.js";

const many = <A>(length: number, fn: (i: number) => A) => Array.from({ length }, (_, i) => fn(i));
const row = (...items: unknown[]) => ({ type: T.ActionRow, components: items });
const option = (i: number) => ({ label: "🦙".repeat(50), value: "n".repeat(98) + i, description: "d".repeat(100) });
const btn = (i: number) => ({
    type: T.Button,
    custom_id: "x".repeat(98) + i,
    label: "🦙".repeat(40),
    style: ButtonStyle.Primary,
});
const reject = (work: () => unknown) => assert.throws(work, DiscordLimitError);

test("button, link, ID, legacy row, action and duplicate limits are checked before transport", () => {
    const legacy = (...rows: unknown[]) => checkComponents(rows, "legacy");
    legacy(...many(5, (i) => row(...many(5, (j) => btn(5 * i + j)))));
    reject(() => legacy(...many(6, (i) => row(btn(i)))));
    reject(() => legacy(row(...many(6, btn))));
    reject(() => legacy(row(btn(1)), row(btn(1))));
    reject(() => legacy(row()));
    reject(() => legacy(btn(1)));
    reject(() => legacy(row({ ...btn(0), label: "x".repeat(81) })));
    reject(() => legacy(row({ ...btn(0), custom_id: "x".repeat(101) })));
    reject(() => legacy(row({ ...btn(0), custom_id: "" })));
    reject(() => legacy(row({ ...btn(0), label: undefined })));
    const link = { type: T.Button, style: ButtonStyle.Link, label: "Open", url: "https://host/".padEnd(512, "x") };
    legacy(row(link));
    reject(() => legacy(row({ ...link, url: link.url + "x" })));
    reject(() => legacy(row({ ...link, custom_id: "extra" })));
    reject(() => legacy(row({ ...link, url: "javascript:void(0)" })));
    reject(() => legacy(row({ ...btn(0), url: link.url })));
    const trimmed = button("pass", "x" + "🦙".repeat(40)).toJSON();
    assert.ok("label" in trimmed && trimmed.label?.length === 80);
    reject(() => one("action").write("u".repeat(94)));
    assert.equal(one("action").write("u".repeat(93)).length, 100);
    assert.equal(bare("okay").write(), "okay");
});

test("select option and default limits include the actual number of choices", () => {
    const options = many(25, option);
    const base = {
        type: T.StringSelect,
        custom_id: "files",
        options,
        placeholder: "p".repeat(150),
        min_values: 0,
        max_values: 25,
    };
    const select = (props: unknown) => checkComponents([row({ ...base, ...(props as object) })], "legacy");
    select({});
    for (const invalid of [
        { min_values: 26 },
        { max_values: 26 },
        { max_values: 0 },
        { options: options.slice(1) },
        { options: [] },
        { options: many(26, option) },
        { options: many(25, () => option(1)) },
        { placeholder: "p".repeat(151) },
        { max_values: 1, options: options.map((o) => ({ ...o, default: true })) },
    ])
        reject(() => select(invalid));
    for (const name of ["label", "value", "description"])
        reject(() => select({ options: [{ ...option(0), [name]: "a".repeat(101) }, ...options.slice(1)] }));
    const roles = {
        type: T.RoleSelect,
        custom_id: "roles",
        max_values: 25,
        default_values: many(25, (i) => ({ type: "role", id: String(i + 1) })),
    };
    checkComponents([row(roles)], "legacy");
    reject(() => checkComponents([row({ ...roles, max_values: 24 })], "legacy"));
    reject(() =>
        checkComponents([row({ ...roles, default_values: [roles.default_values[0], roles.default_values[0]] })], "legacy")
    );
    reject(() => checkComponents([row(roles, btn(1))], "legacy"));
});

test("components V2 count nested nodes, accessories and all text together", async () => {
    const display = (length: number) => ({ type: T.TextDisplay, content: "a".repeat(length) });
    const check = (...components: unknown[]) => checkComponents([{ type: T.Container, components }], "v2");
    check(...many(39, () => display(1)));
    reject(() => check(...many(40, () => display(1))));
    check(display(3980), display(20));
    reject(() => check(display(3981), display(20)));
    const section = { type: T.Section, components: [display(20)], accessory: btn(1) };
    check(section);
    reject(() => check(section, row(btn(1))));
    reject(() => check({ ...section, components: many(4, () => display(20)) }));
    reject(() => check({ ...section, accessory: { type: T.Thumbnail, media: { url: "data:no" } } }));
    reject(() => check({ type: T.MediaGallery, items: many(11, () => ({ media: { url: "https://example.invalid/thumb" } })) }));
    const items = many(40, (i) => ({ text: "Item " + i, controls: buttons(...many(5, (j) => button(i + "-" + j, "Edit"))) }));
    const groups = sectionPages(items, 40);
    assert.ok(groups.length > 2);
    assert.equal(groups.flat().length, 40);
    for (const sections of groups) {
        const sample = await page({
            title: "Review",
            sections,
            footer: "End",
            controls: [buttons(button("next", "Next"))],
            pose: "draft",
        });
        checkComponents(sample.components, "v2");
    }
    const crowded = await page({ title: "Five rows", sections: items.slice(0, 5), footer: "End", pose: "draft" }, true);
    checkComponents(crowded.components, "v2");
    await assert.rejects(page({ title: "Unrepresentable", sections: items.slice(0, 7) }), DiscordLimitError);
});

test("modal limits protect original editable values, field labels, descriptions, hints and file picks", () => {
    const input = {
        type: T.TextInput,
        custom_id: "text",
        style: TextInputStyle.Paragraph,
        min_length: 0,
        max_length: 4000,
        value: "🦙".repeat(2000),
        placeholder: "q".repeat(100),
    };
    const label = { type: T.Label, label: "q".repeat(45), description: "d".repeat(100), component: input };
    const modal = { title: "🦙".repeat(22) + "x", custom_id: "Q".repeat(100), components: [label] };
    checkModal(modal);
    checkModal({ ...modal, components: many(5, (i) => ({ ...label, component: { ...input, custom_id: String(i) } })) });
    for (const change of [
        { title: modal.title + "x" },
        { custom_id: modal.custom_id + "x" },
        { components: [] },
        { components: many(6, (i) => ({ ...label, component: { ...input, custom_id: String(i) } })) },
        { components: [{ ...label, label: label.label + "x" }] },
        { components: [{ ...label, description: label.description + "x" }] },
    ])
        reject(() => checkModal({ ...modal, ...change }));
    const verify = (component: unknown) => checkModal({ ...modal, components: [{ ...label, component }] });
    for (const changes of [
        { value: input.value + "x" },
        { min_length: 4001 },
        { max_length: 4001 },
        { max_length: 3999 },
        { placeholder: input.placeholder + "x" },
        { custom_id: "" },
    ])
        reject(() => verify({ ...input, ...changes }));
    const upload = { type: T.FileUpload, custom_id: "input", required: false, min_values: 0, max_values: 10 };
    verify(upload);
    reject(() => verify({ ...upload, max_values: 11 }));
    reject(() => verify({ ...upload, required: true }));
    reject(() =>
        checkModal({
            toJSON() {
                throw new RangeError("private input");
            },
        })
    );
    reject(() => editableText("abc", "This value", 2));
});
