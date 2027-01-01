import assert from "node:assert/strict";
import { test } from "node:test";
import { publishedAnnouncement } from "./Publish.js";

test("the publish announcement names the editor and the post, then the lock note, summary and details", () => {
    assert.equal(publishedAnnouncement("1", false, "https://x/y", false, {}), "<@1> published the submission! https://x/y");
    assert.equal(
        publishedAnnouncement("1", true, "https://x/y", true, { message: "Fix", detailedDescription: "More" }),
        "<@1> published the submission silently! https://x/y" +
        "\nNote: The submission has been locked to prevent republishing. Please contact an editor/endorser if it needs to be republished." +
        "\nSummary: Fix\nDetails:\nMore",
    );
    assert.equal(publishedAnnouncement("1", false, undefined, false, {}), "<@1> published the submission! undefined");
});
