import "../testing/nativeStubs.js";
import assert from "node:assert/strict";
import test from "node:test";
import { MessageFlags } from "discord.js";
import { splitCustomId } from "../components/CustomIds.js";
import { fakeGuild } from "../testing/FakeGuild.js";
import { screenText } from "../testing/ScreenText.js";
import { page } from "./Design.js";
import { checkComponents } from "./DiscordLimits.js";
import { pageBounds, pageControls } from "./Pagination.js";

const { healthView, HealthPageButton, HealthFilterMenu } = await import("../health/HealthReview.js");
const { HEALTH } = await import("../health/ArchiveHealth.js");
const { settingsPage } = await import("../preferences/Preferences.js");
const { workloadPage, workloads } = await import("../review/QueueClaims.js");
const { getButtons } = await import("../components/buttons/index.js");
const { getMenus } = await import("../components/menus/index.js");

test("page shortcuts remain unique and clamp when a list shrinks", () => {
    for (let pages = 1; pages <= 10; pages++) {
        for (let index = 1; index <= pages; index++) {
            const rows = pageControls(index, pages, n => "page|" + n);
            checkComponents(rows, "legacy");
            assert.equal(rows.length, pages === 1 ? 0 : 1);
            assert.equal(screenText(rows).includes("Next"), index < pages);
            assert.equal(screenText(rows).includes("Previous"), index > 1);
        }
    }
    assert.deepEqual(pageBounds(9, 8, 6), { page: 2, pages: 2, start: 8, end: 16 });
});

test("health filters, uses the same private reply, retains the filter on page changes and rechecks staff access", async () => {
    const holder = fakeGuild(["archiveHealth", "reviewBoard"]);
    const issues = Array.from({ length: 38 }, (_, index) => ({
        id: String(index), code: "IS" + index, url: "", kind: index < 36 ? "broken" as const : "report" as const,
        detail: "Problem " + index, ...(index >= 36 ? { reportId: "report" + index } : {}),
    }));
    const snapshot = { scan: "current", entries: 50, issues, pending: [], links: {}, linksCheckedAt: 1,
        scannedAt: 1, decided: [], release: { since: 0, version: "1.21" } };
    holder.getBotState().setConfig(HEALTH, snapshot);
    let view = healthView(snapshot, 1);
    let updates = 0;
    let denied = "";
    const interaction = (admin: boolean, value = "") => ({
        values: [value], member: { roles: { cache: new Map() } }, user: { id: "staff" },
        inGuild: () => true, inCachedGuild: () => true, memberPermissions: { has: () => admin },
        deferUpdate: async () => { updates++; },
        editReply: async (result: typeof view) => { view = result; },
        reply: async (result: { content: string; flags: number }) => { assert.equal(result.flags, MessageFlags.Ephemeral); denied = result.content; },
    } as never);
    checkComponents(view.components, "legacy");
    assert.ok(getMenus().some(h => h.getID() === "health-filter"));
    assert.ok(getButtons().some(h => h.getID() === "health-page"));
    const filter = new HealthFilterMenu(), nav = new HealthPageButton();
    await filter.execute(holder, interaction(true, "broken"));
    const find = (name: string) => {
        const buttons = view.components.flatMap(r => r.toJSON().components);
        const selected = buttons.find(b => "label" in b && b.label === name);
        assert.ok(selected && "custom_id" in selected);
        const args = nav.customId.read(splitCustomId(selected.custom_id).args);
        assert.ok(args);
        return args;
    };
    assert.equal(find("Next").show, "broken");
    await nav.execute(holder, interaction(true), find("Next"));
    assert.match(screenText(view), /Page 2 of 5/);
    assert.match(screenText(view), /Problem 8/);
    await nav.execute(holder, interaction(true), find("Last"));
    assert.match(screenText(view), /Page 5 of 5/);
    assert.doesNotMatch(screenText(view), /Problem 36/);
    await nav.execute(holder, interaction(false), find("Previous"));
    assert.match(denied, /staff/);
    assert.equal(updates, 3);
    await filter.execute(holder, interaction(true, "report"));
    assert.match(screenText(view), /Page 1 of 1/);
    assert.match(JSON.stringify(view), /health-resolve\|current\|0\|report/);
    assert.doesNotMatch(JSON.stringify(view), /health-page/);
    await filter.execute(holder, interaction(true, "all"));
    assert.match(screenText(view), /Page 1 of 5/);
    holder.getBotState().setConfig(HEALTH, { ...snapshot, issues: issues.slice(0, 2) });
    await nav.execute(holder, interaction(true), find("Last"));
    assert.match(screenText(view), /Page 1 of 1/);
    assert.equal(nav.customId.read(["0", "report"]), null);
    assert.equal(nav.customId.read(["2", "unknown"]), null);
});

test("editor workloads and subscriptions expose working page controls for every entry", async () => {
    const ids = Array.from({ length: 52 }, (_, i) => String(1500000000000000000n + BigInt(i)));
    const loads = workloads(ids, [], {}, 0);
    const settings = { contact: true, helper: true, subscriptions: ids };
    for (const [prefix, pages, model] of [
        ["workload-page", 4, (n: number) => workloadPage(loads, 0, false, n, "IS")],
        ["settings-page", 3, (n: number) => settingsPage(settings, n)],
    ] as const) {
        const outputs = [];
        for (let n = 1; n <= pages; n++) {
            const screen = await page(model(n));
            checkComponents(screen.components, "v2");
            outputs.push(screenText(screen));
            const handler = getButtons().find(h => h.getID() === prefix);
            assert.ok(handler);
            for (const row of model(n).controls!) for (const action of row.toJSON().components) {
                assert.ok("custom_id" in action);
                const { id, args } = splitCustomId(action.custom_id);
                assert.equal(id, prefix);
                assert.ok(handler.customId.read(args));
                if (prefix === "workload-page") assert.equal(args[1], "IS");
            }
        }
        for (const id of ids) assert.equal(outputs.filter(page => page.includes(id)).length, 1);
    }
});
