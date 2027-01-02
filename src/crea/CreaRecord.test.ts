import assert from "node:assert/strict";
import { test } from "node:test";
import type { APIEmbedField } from "discord.js";
import "../testing/nativeStubs.js";

const { findingEmbed, findingMessage, recordLink, recordStateOf, sameRecordState } = await import("./CreaRecord.js");
const { testingField } = await import("./TestingField.js");

const ID = "AAAAAAAAAAAAAAAAAAAAAA";

test("a record answer is read only when it has an unlisted id and whole counts", () => {
    assert.deepEqual(recordStateOf({ recordId: ID, summary: { people: 2, conversations: 3, lastActivity: 1797580000000 } }),
        { id: ID, people: 2, conversations: 3, lastActivity: 1797580000000 });
    assert.deepEqual(recordStateOf({ recordId: ID, summary: { people: 0, conversations: 0, lastActivity: null } }),
        { id: ID, people: 0, conversations: 0, lastActivity: null });
    for (const answer of [null, { ok: true }, { recordId: "short", summary: { people: 1, conversations: 0, lastActivity: null } },
        { recordId: ID, summary: { people: 1.5, conversations: 0, lastActivity: null } }, { recordId: ID, summary: { people: 1, conversations: "2", lastActivity: null } },
        { recordId: ID, summary: { people: 1, conversations: 2, lastActivity: "now" } }, { recordId: ID }]) {
        assert.equal(recordStateOf(answer), null, JSON.stringify(answer));
    }
});

test("the panel changes only when what it shows changes", () => {
    const state = { id: ID, people: 1, conversations: 1, lastActivity: 5 };
    assert.equal(sameRecordState(state, { ...state }), true);
    assert.equal(sameRecordState(null, null), true);
    assert.equal(sameRecordState(state, null), false);
    assert.equal(sameRecordState(state, { ...state, conversations: 2 }), false);
    assert.equal(sameRecordState(state, { ...state, lastActivity: 6 }), false);
});

test("the Tests button opens the record page with its id in the query", () => {
    assert.match(recordLink(ID), new RegExp(`/record/\\?r=${ID}$`));
    assert.doesNotMatch(recordLink(ID), /\/\/record/);
});

const check = { tried: "Released the lever.", observed: "The lamp went dark on tick 19.", next: "Check the other side.",
    at: 1797580000000, tester: "Ava", revision: "1500000000000000002", conversation: "abc_c-123" };
const summary = { people: 2, conversations: 1, timelines: 3, lastActivity: check.at };

test("the current test shows what was tried, observed and left to check with the exact conversation and time", () => {
    const state = recordStateOf({ recordId: ID, summary: { ...summary, latest: { ...check, private: "ignored" } } })!;
    assert.deepEqual(state.latest, check);
    assert.ok(!sameRecordState(state, { ...state, latest: undefined }));
    assert.ok(!sameRecordState(state, { ...state, timelines: 4 }));
    const field = testingField(state, state.latest, check.revision, 1400)!;
    assert.equal(field.name, "Crea testing · Unrated");
    assert.match(field.value, /Tried.*lever[\s\S]*Observed.*tick 19/);
    assert.ok(field.value.includes(`?r=${ID}&c=abc_c-123&t=${check.at}`));
    assert.match(field.value, /Ava.*<t:1797580000:R>/);
    assert.match(testingField(state, state.latest, "other", 1300)!.name, /Earlier draft/);
    assert.match(testingField(state, state.latest, undefined, 1300)!.name, /Earlier draft/);
});

test("findings carry their measured outcome into both the checklist and styled announcement", async () => {
    const colors = new Set<number>();
    for (const outcome of ["pass", "fail", "mixed"] as const) {
        const state = recordStateOf({ recordId: ID, summary: { ...summary, latest: { ...check, next: undefined, outcome } } })!;
        assert.equal(state.latest?.outcome, outcome);
        const title = outcome[0].toUpperCase() + outcome.slice(1);
        assert.equal(testingField(state, state.latest, check.revision, 1400)!.name, `Crea testing · ${title}`);
        const embed = findingEmbed(state, state.latest!, "different").toJSON();
        assert.equal(embed.title, `Crea finding · ${title}`);
        assert.equal(embed.description, check.observed);
        assert.match(embed.footer!.text, /Ava · Earlier draft/);
        assert.equal(embed.url, recordLink(ID, check));
        assert.deepEqual(embed.fields!.map(field => field.name), ["Tried", "Evidence"]);
        assert.ok(embed.fields![1].value.includes(recordLink(ID, check)));
        const message = await findingMessage(state, state.latest!, check.revision, true);
        assert.equal(message.files.length, 1);
        assert.equal(message.files[0].name, `llamabot-icon-test${title}.png`);
        assert.equal(message.embeds[0].thumbnail?.url, `attachment://${message.files[0].name}`);
        const plain = await findingMessage(state, state.latest!, check.revision, false);
        assert.equal(plain.files.length, 0);
        assert.equal(plain.embeds[0].thumbnail, undefined);
        assert.equal(plain.embeds[0].url, embed.url);
        colors.add(embed.color!);
    }
    assert.equal(colors.size, 3);
    assert.equal(recordStateOf({ recordId: ID, summary: { ...summary, latest: { ...check, outcome: "invented" } } })!.latest, undefined);
});

test("no findings for visits or malformed responses, no private text, injected links, mentions or hidden chat evidence", () => {
    for (const bad of [{ at: -1 }, { tried: "https://site.test" }, { conversation: "tag&x=more" }, { next: "here\nnow" },
        { observed: "<@1234>" }, { next: "@everyone" }, { next: "a".repeat(181) }, { observed: "||spoiler||" }, { revision: "invalid" }]) {
        const state = recordStateOf({ recordId: ID, summary: { ...summary, latest: { ...check, ...bad } } })!;
        assert.equal(state.latest, undefined);
        const manual = testingField(state, state.latest, check.revision, 1000)!;
        assert.match(manual.value, /3 timelines saved.*No assistant findings/);
        assert.doesNotMatch(manual.value, /passed|failed|&c=/i);
    }
    const visit = recordStateOf({ recordId: ID, summary: { ...summary, conversations: 0, timelines: 0, latest: check } })!;
    assert.equal(visit.latest, undefined);
    assert.match(testingField(visit, visit.latest, check.revision, 1000)!.value, /Session opened/);
    assert.equal(testingField({ ...visit, people: 0 }, undefined, undefined, 1000), null);
    assert.equal(recordStateOf({ recordId: ID, summary: { ...summary, people: -1 } }), null);
});

test("a packed checklist keeps the evidence pointer whole or omits the field", () => {
    const long = "*[".repeat(90), state = { ...summary, id: ID };
    const latest = { ...check, tried: long, observed: long, next: long };
    for (const limit of [0, 96, 160, 180, 630, 900, 1600]) {
        const field = testingField(state, latest, check.revision, limit);
        if (!field) { assert.ok(limit < 160); continue; }
        assert.ok(field.value.length <= 1024 && field.value.length + field.name.length <= limit);
        assert.ok(field.value.includes(`[View evidence](<${recordLink(ID, check)}>)`));
    }
});

test("a saved test follows its actual inputs, including when the draft id and filename did not change", () => {
    const used = { id: "123", name: "lamp.litematic", hash: "a".repeat(64), changed: false };
    const other = { id: "124", name: "spare.schem", hash: "b".repeat(64) };
    const response = recordStateOf({ recordId: ID, summary: { ...summary, files: [used, other],
        latest: { ...check, outcome: "pass", files: [used] } } })!;
    const current = (selected: typeof other[]) => testingField(response, response.latest, check.revision, 1400, selected)!;
    assert.equal(current([used]).name, "Crea testing · Pass");
    assert.match(current([{ ...used, name: "lever.schem" }]).value, /Files used.*lever\.schem/);
    assert.doesNotMatch(current([used, { ...other, hash: "d".repeat(64) }]).name, /outdated/);
    assert.doesNotMatch(current([{ ...used, id: "234" }]).name, /outdated/);
    for (const selection of [[], [other], [{ ...used, hash: "c".repeat(64) }]]) {
        const field = current(selection);
        assert.equal(field.name, "Crea testing · Pass · Potentially outdated");
        assert.match(field.value, /Changed or removed.*lamp\.litematic/);
        assert.doesNotMatch(field.value, /spare|a{64}/);
        assert.match(field.value, /View evidence/);
        assert.equal(testingField(response, undefined, check.revision, 1200, selection)?.name, "Crea testing · Potentially outdated");
    }
    assert.equal(current([{ ...used, hash: "" }]).name, "Crea testing · Pass");
    const older = { ...response.latest!, files: [{ ...used, changed: true }] };
    const embed = findingEmbed(response, older, check.revision).toJSON();
    assert.match(embed.title!, /Pass · Potentially outdated/);
    assert.ok(embed.fields?.some(row => row.name === "Changed or removed" && row.value === "lamp.litematic"));
    assert.ok(!JSON.stringify(embed).includes(used.hash));
});

test("file warnings survive tight budgets and malformed filenames cannot inject markup", () => {
    const files = Array.from({length: 40}, (_, i) => ({id: String(i), name: "*".repeat(145) + ".litematic",
        hash: i.toString(16).padStart(64, "0"), changed: true}));
    const latest = { ...check, files: [...files, ...["<@123>", "@everyone", "https://attack", "foo\nbar"].map((name, i) =>
        ({...files[i], name, hash: (100+i).toString(16).padStart(64, "0")}))] };
    const state = recordStateOf({recordId: ID, summary: {...summary, latest}})!;
    assert.deepEqual(state.latest?.files, files);
    const embed = findingEmbed(state, state.latest!, check.revision).toJSON();
    assert.ok(embed.fields?.every(row => row.value.length <= 1024));
    const displayed = [embed.title, embed.description, embed.url, embed.footer?.text,
        ...embed.fields!.flatMap(field => [field.name, field.value])].join("\n");
    assert.doesNotMatch(displayed, /@everyone|<@|attack|foo/);
    for (const room of [210, 240, 410, 1000, 3000]) {
        const field: APIEmbedField = testingField(state, state.latest, check.revision, room)!;
        assert.match(field.name, /Potentially outdated/);
        assert.ok(field.value.includes(recordLink(ID, check)));
        assert.ok(field.value.length <= 1024 && field.value.length + field.name.length <= room);
    }
});

test("a superseded finding keeps the original evidence link and points to the correction", async () => {
    const target = { conversation: "updated", at: check.at + 1 };
    const old = { ...check, outcome: "mixed", supersededBy: target };
    const updated = { ...check, ...target, outcome: "pass" };
    const snapshot = recordStateOf({ recordId: ID, summary: { ...summary, recent: [updated, old], latest: updated } })!;
    assert.equal(snapshot.latest?.outcome, "pass");
    const message = await findingMessage(snapshot, snapshot.recent![1], check.revision, true);
    const embed = message.embeds[0];
    assert.equal(embed.thumbnail?.url, "attachment://llamabot-icon-superseded.png");
    assert.equal(embed.title, "Crea finding · Mixed · Superseded");
    assert.ok(embed.fields?.find(f => f.name === "Evidence")?.value.includes(recordLink(ID, check)));
    assert.ok(embed.fields?.find(f => f.name === "Superseded")?.value.includes(recordLink(ID, target)));
    const malformed = [ { ...target, at: check.at }, { ...target, conversation: "https://example.org/<@123>" } ];
    const refused = recordStateOf({ recordId: ID, summary: { ...summary, latest: old, recent: malformed.map(supersededBy => ({ ...old, supersededBy })) } })!;
    assert.equal(refused.latest, undefined);
    assert.deepEqual(refused.recent, []);
});
const totals = {pass: 41, fail: 1, mixed: 2, unrated: 0, invalid: 1, changed: 3, superseded: 9, untested: 1, unknown: 0};

test("current outcomes and the highest-priority finding are independent of the notification window", () => {
    const latest = {...check, outcome: "pass"};
    const featured = {...check, outcome: "fail", branch: 123, observed: "Power stopped after one tick."};
    const state = recordStateOf({recordId: ID, summary: {...summary, counts: totals, latest, featured, recent: [latest]}})!;
    assert.deepEqual(state.counts, totals);
    assert.equal(state.featured?.observed, featured.observed);
    const field = testingField(state, state.featured, check.revision, 1024)!;
    assert.equal(field.name, "Crea testing · Failed · 1 of 42 checks failed · 3 outdated");
    assert.match(field.value, /Power stopped.*\n1 file without findings/);
    assert.ok(!sameRecordState(state, {...state, counts: {...totals, pass: 42}}));
    for (const value of [null, -1, "2", 1.5, NaN, 1e16]) {
        const malformed = recordStateOf({recordId: ID, summary: {...summary, counts: {...totals, mixed: value}, latest, featured: {...featured, branch: value}}})!;
        assert.equal(malformed.counts, undefined);
        assert.equal(malformed.featured?.branch, undefined);
        assert.equal(malformed.latest?.outcome, "pass");
    }
});

test("mixed evidence alone is inconclusive and never takes the place of a current pass or failure", async () => {
    const {primaryFinding} = await import("./CreaRecord.js");
    const mixed = {...check, outcome: "mixed", observed: "Inconsistent timing"};
    const counts = {...totals, fail: 0, pass: 0, changed: 0};
    for (const outcome of ["pass", "fail", "mixed"]) {
        const result = {...check, at: check.at - 1, outcome};
        const state = recordStateOf({recordId: ID, summary: {...summary, counts: {...counts, [outcome]: 1},
            latest: mixed, featured: mixed, recent: [mixed, result]}})!;
        const field = testingField(state, primaryFinding(state), check.revision, 1024)!;
        assert.equal(field.name, "Crea testing · " + (outcome === "pass" ? "Passed" : outcome === "fail" ? "Failed" : "Inconclusive"));
        assert.equal(field.value.includes("Inconsistent timing"), outcome === "mixed");
    }
});

test("only current failed findings get feedback and only a known branch gets a detached Crea link", async () => {
    const state = {id: ID, ...summary};
    const fail = {...check, outcome: "fail" as const, branch: 0};
    const links = async (row: Parameters<typeof findingMessage>[1], enabled = true) => {
        const answer = await findingMessage(state, row, check.revision, false, enabled);
        return answer.components.flatMap(buttons => buttons.toJSON().components);
    };
    const actions = await links(fail);
    assert.deepEqual(actions.map(b => "label" in b && b.label), ["Open in Crea", "Add to feedback"]);
    const link = new URL("url" in actions[0] ? actions[0].url : "");
    assert.equal(link.search, "?testCopy=1");
    assert.equal(link.hash, "#r=" + ID + "&branch=0&c=" + check.conversation + "&t=" + check.at);
    assert.doesNotMatch(link.href, /grant|token|session=/);
    const feedback = "custom_id" in actions[1] && actions[1].custom_id;
    assert.ok(feedback && /^crea-feedback\|[a-f0-9]{24}$/.test(feedback));
    assert.equal((await links({...fail, branch: undefined})).length, 1);
    assert.equal((await links(fail, false)).length, 1);
    for (const disabled of [{...fail, outcome: "pass" as const}, {...fail, outcome: "mixed" as const},
        {...fail, excluded: {at: fail.at + 100, by: "Editor"}},
        {...fail, supersededBy: {at: fail.at + 1, conversation: "new"}},
        {...fail, files: [{id: "old", name: "a.litematic", hash: "0".repeat(64), changed: true}]}]) {
        assert.deepEqual((await links(disabled)).map(b => "label" in b && b.label), ["Open in Crea"]);
    }
});

test("matching files retain finding totals when an older record omits the optional change flag", async () => {
    const { currentCounts } = await import("./FindingOverview.js");
    const file = { id: "123", name: "lamp.schem", hash: "e".repeat(64) };
    const record = { files: [file], counts: totals };
    assert.deepEqual(currentCounts(record, [file]), totals);
    assert.deepEqual(currentCounts(record, [{ ...file, name: "renamed.schem" }]), totals);
    assert.equal(currentCounts(record, []), undefined);
    assert.equal(currentCounts(record, [{ ...file, hash: "c".repeat(64) }]), undefined);
    assert.equal(currentCounts({ ...record, files: [{ ...file, changed: true }] }, [file]), undefined);
});
