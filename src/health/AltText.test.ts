import "../testing/nativeStubs.js";
import assert from "node:assert/strict";
import test from "node:test";
import { ConfigManager } from "../config/ConfigManager.js";
import type { Submission } from "../submissions/Submission.js";
import type { Image } from "../submissions/Image.js";
import { fakeGuild } from "../testing/FakeGuild.js";

const { SubmissionConfigs } = await import("../submissions/SubmissionConfigs.js");
const { confirmAltText, draftAltText, imageFields, imageVersion } = await import("./AltText.js");
const { AltTextModal } = await import("./AltTextView.js");

function fixture() {
    const config = new ConfigManager("unused.json");
    const holder = fakeGuild(["archiveHealth", "reviewBoard"]);
    const images = [{ id: "first", hash: "a", name: "first.png" }, { id: "second", hash: "b", name: "second.png", alt: "From the author" }] as Image[];
    config.setConfig(SubmissionConfigs.IMAGES, images);
    config.setConfig(SubmissionConfigs.ALT_DRAFTS, { first: { hash: "a", text: "Draft" }, second: { hash: "b", text: "Other draft" } });
    const submission = { getConfigManager: () => config, getGuildHolder: () => holder } as Submission;
    return { config, holder, submission, images };
}

test("the author reviews drafts alongside confirmed text and may edit or clear either", () => {
    const { submission, config, images } = fixture();
    assert.deepEqual(imageFields(submission).map(field => field.text), ["Draft", "From the author"]);
    assert.equal(images[0].alt, undefined);
    const modal = new AltTextModal().getBuilder(submission).toJSON();
    assert.equal(modal.components.length, 2);
    assert.match(JSON.stringify(modal), /AI draft/);
    assert.ok(confirmAltText(submission, imageVersion(images), ["  A   line of hoppers. ", ""]));
    assert.deepEqual(config.getConfig(SubmissionConfigs.IMAGES)?.map(image => image.alt), ["A line of hoppers.", undefined]);
    assert.deepEqual(config.getConfig(SubmissionConfigs.ALT_DRAFTS), {});
    assert.equal(confirmAltText(submission, imageVersion(images), ["stale", "stale"]), false);
});

test("image replacement invalidates a draft and stale form, and the manual path needs no model", async () => {
    const { submission, config, images } = fixture();
    const before = imageVersion(images);
    images[0].hash = "new";
    assert.equal(imageFields(submission)[0].text, "");
    assert.equal(confirmAltText(submission, before, ["stale", ""]), false);
    await draftAltText(submission);
    assert.ok(confirmAltText(submission, imageVersion(images), ["Manual", "From the author"]));
    assert.equal(config.getConfig(SubmissionConfigs.IMAGES)?.[0].alt, "Manual");
});
