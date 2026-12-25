import "../testing/nativeStubs.js";
import assert from "node:assert/strict";
import { test } from "node:test";
import { BOT_FEATURES, type BotFeature } from "../features/Features.js";
import { fakeGuild } from "../testing/FakeGuild.js";
import { GuildConfigs } from "../config/GuildConfigs.js";
import { checkCommands } from "./CommandLimits.js";
import { getItemsFromArray } from "./CommandDeploy.js";
import { DiscordLimitError } from "../ui/DiscordLimits.js";

test("every command serializes with all features on and all registration names remain unique", async () => {
    const { getCommands } = await import("../commands/index.js");
    const { getButtons } = await import("../components/buttons/index.js");
    const { getMenus } = await import("../components/menus/index.js");
    const { getModals } = await import("../components/modals/index.js");
    for (const features of [[], Object.keys(BOT_FEATURES) as BotFeature[]]) {
        const holder = fakeGuild(features);
        if (features.length) holder.getConfigManager().setConfig(GuildConfigs.CREA_FEATURES, ["testWithCrea", "publishToCrea"]);
        const commands = getCommands().map((command) => command.getBuilder(holder).toJSON());
        checkCommands(commands);
        assert.ok(!commands.some((c) => c.name === "token"));
        assert.ok(commands.some((c) => c.name === "mwa"));
        assert.ok(commands.some((c) => c.name === "review"));
        const deletion = commands.find((c) => c.name === "deleteconvo");
        assert.ok(deletion && "description" in deletion && deletion.description.includes("30"));
    }
    assert.doesNotThrow(() => getItemsFromArray(getButtons()));
    assert.doesNotThrow(() => getItemsFromArray(getMenus()));
    assert.doesNotThrow(() => getItemsFromArray(getModals()));
});

test("deployment checks every level, longest localization, individual input and aggregate limits", () => {
    const valid = { name: "llama", description: "Run a test" };
    const option = (i: number) => ({ type: 3, name: "item" + i, description: "Pick" });
    const many = Array.from({ length: 25 }, (_, i) => option(i));
    const value = (i: number) => ({ name: String(i), value: "z".repeat(97) + String(i) });
    const choices = Array.from({ length: 25 }, (_, i) => value(i));
    const large = { ...valid, options: many.slice(0, 2).map((o) => ({ ...o, choices })) };
    checkCommands([large]);
    checkCommands([{ ...valid, options: many }]);
    const localized = choices.map((c) => ({ ...c, name_localizations: { es: "i".repeat(99) } }));
    const invalid = [
        { ...valid, name: "a".repeat(33) },
        { ...valid, description: "b".repeat(101) },
        { ...valid, options: [...many, option(26)] },
        { ...valid, options: [option(1), option(1)] },
        { ...valid, options: [{ ...option(1), max_length: 6001 }] },
        { ...valid, options: [{ ...option(1), min_length: 10, max_length: 2 }] },
        { ...valid, options: [{ ...option(1), choices: [...choices, value(26)] }] },
        { ...valid, options: [{ ...option(1), choices, autocomplete: true }] },
        { ...valid, options: [{ ...option(1), choices: [{ name: "a", value: "z".repeat(101) }] }] },
        { ...valid, options: many.slice(0, 2).map((o) => ({ ...o, choices: localized })) },
        {
            ...valid,
            options: [{ ...option(1), options: [{ ...option(2), description_localizations: { fr: "a".repeat(101) } }] }],
        },
    ];
    for (const cmd of invalid) assert.throws(() => checkCommands([cmd]), DiscordLimitError);
    for (const [type, cap] of [
        [1, 100],
        [2, 15],
        [3, 15],
    ]) {
        const full = Array.from({ length: cap }, (_, i) => ({ ...valid, name: "llama" + i, type }));
        checkCommands(full);
        assert.throws(() => checkCommands([...full, { ...valid, type }]), DiscordLimitError);
        assert.throws(() => checkCommands([full[0], full[0]]), DiscordLimitError);
    }
});
