import "../testing/nativeStubs.js";
import assert from "node:assert/strict";
import test from "node:test";
import type { ArchiveEntryData } from "../archive/ArchiveEntry.js";
import type { ArchiveChannelReference } from "../archive/RepositoryConfigs.js";
import type { EntryFacts } from "./HealthRules.js";
import { checkDueLinks, externalLinks } from "./LinkChecks.js";

const { inspectEntry, tidyEntry, dictionaryCandidates } = await import("./HealthRules.js");
const { renameField } = await import("./Tidiness.js");

const DAY = 86_400_000;
const CDN = "https://media.discordapp.net/attachments/123456789012345678/123456789012345679/diagram.png?ex=ff&hm=ab";
const LINK = "https://www.youtube.com/watch?v=abc";

function facts(): EntryFacts {
    return {
        entry: {
            id: "1", name: "Mixed item sorter", code: "IS001", tags: [{ id: "x", name: "Untested" }],
            updatedAt: 100, records: { versions: "1.21+", notes: `See [a video](${LINK})` }, attachments: [],
        } as unknown as ArchiveEntryData,
        channel: { name: "Sorters", category: "Storage" } as ArchiveChannelReference,
        comments: [CDN], reports: [], recordAt: 100,
    };
}

test("unsaved comment figures, unavailable links, missing builds, version changes and testing tags are independent", () => {
    const row = facts();
    const release = { version: "26.4.1", since: 200 };
    const issues = inspectEntry(row, { [LINK]: { misses: 2, at: 0 } }, release);
    assert.deepEqual(issues.map(issue => issue.kind), ["cdn", "dead", "missing", "untested", "retest"]);
    row.channel.name = "Testing guides";
    row.entry.figures = [{ url: CDN.split("?")[0].replace("media.discordapp.net", "cdn.discordapp.com"), path: "figures/diagram.png" }];
    row.recordAt = 300;
    assert.deepEqual(inspectEntry(row, {}, release).map(issue => issue.kind), ["untested"]);
});

test("link checks are spaced, recover cleanly and ignore local, credentialed and other non-public URLs", async () => {
    const urls = new Set(externalLinks(`${LINK} ${CDN} ${LINK}#time http://127.0.0.1/ https://localhost/private https://name@host.org/ https://example.org:1234/`));
    assert.deepEqual([...urls], [LINK]);
    const first = await checkDueLinks(urls, {}, DAY, async () => "missing");
    assert.equal(first[LINK].misses, 1);
    const soon = await checkDueLinks(urls, first, DAY + 200, async () => { throw new Error("should not run"); });
    assert.deepEqual(soon, first);
    const second = await checkDueLinks(urls, first, 2 * DAY, async () => "missing");
    assert.equal(second[LINK].misses, 2);
    const timeout = await checkDueLinks(urls, second, 10 * DAY, async () => "unknown");
    assert.equal(timeout[LINK].misses, 2);
    const fixed = await checkDueLinks(urls, timeout, 17 * DAY, async () => "ok");
    assert.equal(fixed[LINK].misses, 0);
    assert.deepEqual(await checkDueLinks(new Set(), fixed, 18 * DAY), {});
});

test("cleanup proposes only unambiguous, available destinations, keeps section order and never overwrites a section", () => {
    const { entry } = facts();
    entry.records = { "sourced-components": "A", versions: "1.21+", notes: "B" };
    entry.tags = [{ id: "1", name: "Functional" }];
    const sections = ["sourced components", "versions", "notes"];
    const tags = ["Tested & Functional"];
    assert.deepEqual(tidyEntry(entry, sections, tags, tags).map(item => item.kind), ["version", "section", "tag"]);
    assert.deepEqual(Object.keys(renameField(entry.records, "sourced-components", "sourced components")), sections);
    entry.records["sourced components"] = "Existing";
    assert.throws(() => renameField(entry.records, "sourced-components", "sourced components"), /changed/);
    assert.deepEqual(tidyEntry(entry, sections, tags, []).map(item => item.kind), ["version"]);
});

test("dictionary gaps count distinct posts and exclude known terms and file formats", () => {
    const posts = ["IS001", "IS002", "IS003"].map(code => ({ code, text: "MIS QC MIS PNG IS012" }));
    posts[0].text += " BUD BUD BUD";
    assert.deepEqual([...dictionaryCandidates(posts, new Set(["qc"]))], [["MIS", ["IS001", "IS002", "IS003"]]]);
});
