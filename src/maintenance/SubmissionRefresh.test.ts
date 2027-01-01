import "../testing/nativeStubs.js";
import assert from "node:assert/strict";
import { test } from "node:test";
import { fakeGuild } from "../testing/FakeGuild.js";
import { ConfigManager } from "../config/ConfigManager.js";

const { refreshAllSubmissionStatuses } = await import("./SubmissionStatusRefresh.js");
const { refreshAllDrafts } = await import("./RevisionRefresh.js");

test("a failed load during maintenance leaves other submissions eligible for both refreshes", async t => {
    t.mock.method(console, "error", () => {});
    const holder = fakeGuild();
    const visits: string[] = [];
    const thread = { archived: true, setArchived: async () => visits.push("closed twice") };
    const sub = {
        getConfigManager: () => new ConfigManager("refresh-never-written.json"),
        getSubmissionChannel: async () => thread,
        save: async () => {},
        statusUpdated: async () => visits.push("updated"),
        getRevisionsManager: () => ({ getCurrentRevision: () => { visits.push("checked draft"); return null; } }),
    };
    Object.assign(holder, {
        getSubmissionsManager: () => ({
            getSubmissionsList: async () => ["broken", "healthy"],
            getSubmission: async (id: string) => {
                if (id === "broken") throw new Error("unreadable draft");
                return sub;
            },
        }),
        getRepositoryManager: () => ({ findEntryBySubmissionId: async () => null }),
    });
    const notices: string[] = [];
    await refreshAllSubmissionStatuses(holder, async text => notices.push(text));
    assert.equal(notices.length, 1);
    assert.match(notices[0], /broken/);
    assert.deepEqual(await refreshAllDrafts(holder), { errors: 1, submissionsTouched: 0, draftsUpdated: 0 });
    assert.deepEqual(visits, ["updated", "checked draft"]);
});
