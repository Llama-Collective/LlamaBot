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
const { cdnLinks, figurePath, localFigures, recordsText, saveFigures } = await import("./Figures.js");
const { suggestRelations } = await import("./Relations.js");
const { decideSuggestion, openSuggestions } = await import("../review/Suggestions.js");

const CDN = "https://cdn.discordapp.com/attachments/100000000000000001/100000000000000002/view.png";
const SIGNED = CDN + "?ex=ff&is=12&hm=34";

function entryData(): ArchiveEntryData {
    return {
        id: "3", code: "IS003", name: "Sorter", reservedCodes: ["IS003"], pastPostThreadIds: [],
        records: { description: `A [figure](${SIGNED}). Based on IS001.`, versions: ["1.21+"] },
        authors: [], endorsers: [], tags: [], images: [], attachments: [], styles: {}, references: [],
        author_references: [], archivedAt: 0, updatedAt: 0, num_comments: 0,
    };
}

test("figures use signed CDN sources, one stable local name and only image paths", () => {
    const text = recordsText({ notes: [{ title: "Figures", items: [CDN, SIGNED, SIGNED.replace("cdn.discordapp.com", "media.discordapp.net")] }] });
    const links = cdnLinks(text + " " + CDN.replace("png", "exe"));
    assert.equal(links.length, 1);
    assert.equal(links[0].url, CDN);
    assert.match(links[0].source, /\?ex=ff&is=12&hm=34$/);
    assert.equal(figurePath(links[0]), "figures/100000000000000002-view.png");
    assert.equal(localFigures(text, [{ url: CDN, path: "../other-file" }]), text);
    assert.equal(localFigures(text, []), text);
    assert.equal(cdnLinks(CDN.replace("discordapp.com", "discordapp.com.example")).length, 0);
});

test("published metadata survives save, load, republish and figure removal without changing the original post", async t => {
    const folder = await fs.mkdtemp(path.join(process.cwd(), "test-figures-"));
    t.after(() => fs.rm(folder, { recursive: true, force: true }));
    const data = entryData();
    const config = new ConfigManager("unused.json");
    config.setConfig(SubmissionConfigs.RELATIONS, [{ kind: "derived-from", code: "IS001", confirmedBy: "42", at: 1 }]);
    const submission = { getConfigManager: () => config } as Submission;
    addHealthFields(fakeGuild(), submission, data);
    assert.equal(data.relations, undefined);
    assert.equal(data.versionRange, undefined);
    addHealthFields(fakeGuild(["archiveHealth", "reviewBoard"]), submission, data);
    const file = path.join(folder, "source");
    await fs.writeFile(file, "image");
    await saveFigures(data, folder, [], { folder, files: new Map([[CDN, file]]) }, []);
    const entry = new ArchiveEntry(data, folder);
    await entry.savePrivate();
    const loaded = (await ArchiveEntry.fromFolder(folder))!.getData();
    assert.deepEqual(loaded.relations, [{ kind: "derived-from", code: "IS001" }]);
    assert.deepEqual(loaded.versionRange, { min: "1.21", source: "versions" });
    assert.deepEqual(loaded.records, entryData().records);
    const previous = loaded.figures!;
    assert.equal(previous.length, 1);
    assert.equal(previous[0].url, CDN);
    await saveFigures(loaded, folder, previous, null, []);
    assert.deepEqual(loaded.figures, previous);
    assert.equal(await fs.readFile(path.join(folder, previous[0].path), "utf-8"), "image");
    const readme = makeEntryReadMe(loaded, [], {});
    assert.ok(readme.includes(`[figure](${previous[0].path})`));
    assert.ok(readme.includes("Derived from: IS001"));
    loaded.records.description = "No longer in the post.";
    await saveFigures(loaded, folder, previous, null, [{ content: SIGNED }]);
    assert.deepEqual(loaded.figures, previous);
    await saveFigures(loaded, folder, previous, null, []);
    assert.equal(loaded.figures, undefined);
    await assert.rejects(fs.access(path.join(folder, previous[0].path)));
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
