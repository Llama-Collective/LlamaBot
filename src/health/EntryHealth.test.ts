import "../testing/nativeStubs.js";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import type { ArchiveEntryData } from "../archive/ArchiveEntry.js";
import { ConfigManager } from "../config/ConfigManager.js";
import { GuildConfigs } from "../config/GuildConfigs.js";
import type { Submission } from "../submissions/Submission.js";
import type { Revision } from "../submissions/Revision.js";
import { fakeGuild } from "../testing/FakeGuild.js";

const { ArchiveEntry } = await import("../archive/ArchiveEntry.js");
const { makeEntryReadMe } = await import("../archive/ReadMeMaker.js");
const { SubmissionConfigs } = await import("../submissions/SubmissionConfigs.js");
const { addHealthFields, relationMentions } = await import("./EntryHealth.js");
const { recordsText } = await import("./VersionRange.js");
const { suggestRelations } = await import("./Relations.js");
const { decideSuggestion, openSuggestions } = await import("../review/Suggestions.js");

function entryData(): ArchiveEntryData {
    return {
        id: "3", code: "IS003", name: "Sorter", reservedCodes: ["IS003"], pastPostThreadIds: [],
        records: { description: "Based on IS001.", versions: ["1.21+"] },
        authors: [], endorsers: [], tags: [], images: [], attachments: [], styles: {}, references: [],
        author_references: [], archivedAt: 0, updatedAt: 0, num_comments: 0,
    };
}

test("health checks read the text of nested lists in section order", () => {
    const text = recordsText({ description: "Sorter", notes: [{ title: "Parts", items: ["Hopper", "Comparator"] }] });
    assert.equal(text, "Sorter\nParts\nHopper\nComparator");
});

test("published relations and version ranges survive save and load without changing the original post", async t => {
    const folder = await fs.mkdtemp(path.join(process.cwd(), "test-entry-health-"));
    t.after(() => fs.rm(folder, { recursive: true, force: true }));
    const data = entryData();
    const config = new ConfigManager("unused.json");
    config.setConfig(SubmissionConfigs.RELATIONS, [{ kind: "derived-from", code: "IS001", confirmedBy: "42", at: 1 }]);
    const submission = { getConfigManager: () => config } as Submission;
    addHealthFields(fakeGuild(), submission, data);
    assert.equal(data.relations, undefined);
    assert.equal(data.versionRange, undefined);
    addHealthFields(fakeGuild(["archiveHealth", "reviewBoard"]), submission, data);
    const entry = new ArchiveEntry(data, folder);
    await entry.savePrivate();
    const loaded = (await ArchiveEntry.fromFolder(folder))!.getData();
    assert.deepEqual(loaded.relations, [{ kind: "derived-from", code: "IS001" }]);
    assert.deepEqual(loaded.versionRange, { min: "1.21", source: "versions" });
    assert.deepEqual(loaded.records, entryData().records);
    assert.ok(makeEntryReadMe(loaded, [], {}).includes("Derived from: IS001"));
});

test("relations are tied to known posts in this archive, separated by clause and never self-referential", () => {
    const found = relationMentions("V2 of IS001. Based on IS002, uses a component from IS004.\nVariant of IS003 or XY999.\nBased on is002.", new Set(["IS001", "IS002", "IS003", "IS004"]), ["IS003"]);
    assert.deepEqual(found.map(({ kind, code }) => [kind, code]), [
        ["supersedes", "IS001"], ["derived-from", "IS002"], ["uses-component-from", "IS004"],
    ]);
});

test("an edited draft invalidates an old proposal and only acceptance records a relation", async () => {
    const guild = fakeGuild(["archiveHealth", "reviewBoard"]);
    const config = new ConfigManager("unused.json");
    let current = "r1";
    const draft = () => ({ id: current, records: entryData().records }) as Revision;
    const submission = {
        getId: () => "3", getGuildHolder: () => guild, getConfigManager: () => config,
        getRevisionsManager: () => ({ getCurrentRevision: draft }),
        run: (work: () => Promise<void>) => work(), save: async () => {},
    } as unknown as Submission;
    Object.assign(guild, {
        getDictionaryManager: () => ({ getArchiveIndex: async () => ({
            codeToId: new Map([["IS001", "1"]]), idToData: new Map([["1", { code: "IS001" }]]),
        }) }),
        getSubmissionsManager: () => ({ getSubmission: async () => submission }),
        getRepositoryManager: () => ({ getEntryByPostCode: async () => ({ entry: { getData: () => ({ id: "1" }) } }) }),
    });
    await suggestRelations(submission, draft());
    const first = openSuggestions(submission)[0];
    assert.equal(first.payload.code, "IS001");
    assert.deepEqual(config.getConfig(SubmissionConfigs.RELATIONS), []);
    current = "r2";
    assert.match((await decideSuggestion(submission, first.id, true, "42"))!, /draft has changed/);
    await suggestRelations(submission, draft());
    assert.equal(openSuggestions(submission).length, 1);
    const second = openSuggestions(submission)[0];
    guild.getConfigManager().setConfig(GuildConfigs.BOT_FEATURES, ["reviewBoard"]);
    assert.match((await decideSuggestion(submission, second.id, true, "42"))!, /turned off/);
    guild.getConfigManager().setConfig(GuildConfigs.BOT_FEATURES, ["reviewBoard", "archiveHealth"]);
    assert.equal(await decideSuggestion(submission, second.id, true, "42"), null);
    assert.equal(config.getConfig(SubmissionConfigs.RELATIONS)[0].confirmedBy, "42");
    await suggestRelations(submission, draft());
    assert.equal(openSuggestions(submission).length, 0);
});
