import assert from "node:assert/strict";
import { test } from "node:test";
import { buildGithubMediaContentURL, buildGithubRawContentURL, getGithubOwnerAndProject, getRepositoryKey } from "./GithubUrls.js";

test("a repository URL names its owner and project, without .git", () => {
    assert.deepEqual(getGithubOwnerAndProject("https://github.com/Owner/Repo.git"), { owner: "Owner", project: "Repo" });
    assert.throws(() => getGithubOwnerAndProject("https://github.com/owner"), /Invalid GitHub URL/);
});

test("repository keys are lowercase owner/project, or null for a URL that names none", () => {
    assert.equal(getRepositoryKey("  https://github.com/Owner/Repo.git "), "owner/repo");
    assert.equal(getRepositoryKey("https://github.com/owner/repo/tree/main"), "owner/repo");
    assert.equal(getRepositoryKey("not a url"), null);
    assert.equal(getRepositoryKey("https://github.com/owner"), null);
});

test("raw and media URLs join the path without doubled slashes", () => {
    assert.equal(buildGithubRawContentURL("o", "p", "main", "/a/b.png/"), "https://raw.githubusercontent.com/o/p/refs/heads/main/a/b.png");
    assert.equal(buildGithubMediaContentURL("o", "p", "main"), "https://media.githubusercontent.com/media/o/p/refs/heads/main");
});
