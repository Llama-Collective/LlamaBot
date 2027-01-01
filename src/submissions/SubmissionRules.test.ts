import assert from "node:assert/strict";
import { test } from "node:test";
import { AuthorType, type DiscordAuthor } from "./Author.js";
import { countedEndorsers, hasRequiredSettings, nextStatus, statusTagNames } from "./SubmissionRules.js";
import { SubmissionStatus } from "./SubmissionStatus.js";

const author = (id: string): DiscordAuthor => ({ type: AuthorType.DiscordExternal, id, username: `user${id}`, iconURL: "" });

test("a submission needs every setting chosen; empty lists count as chosen", () => {
    const complete = { authors: [], archiveChannelId: "1", tags: [], images: [], attachments: [] };
    assert.equal(hasRequiredSettings(complete), true);
    assert.equal(hasRequiredSettings({ ...complete, authors: null }), false);
    assert.equal(hasRequiredSettings({ ...complete, archiveChannelId: "" }), false);
    assert.equal(hasRequiredSettings({ ...complete, tags: null }), false);
    assert.equal(hasRequiredSettings({ ...complete, images: null }), false);
    assert.equal(hasRequiredSettings({ ...complete, attachments: null }), false);
});

test("self-endorsements count unless disallowed", () => {
    const endorsers = [author("1"), author("2")];
    assert.deepEqual(countedEndorsers(endorsers, [author("1")], false), endorsers);
    assert.deepEqual(countedEndorsers(endorsers, [author("1")], true), [author("2")]);
    assert.deepEqual(countedEndorsers(endorsers, null, true), endorsers);
});

test("status tags follow the status, then locked, then on hold", () => {
    assert.deepEqual(statusTagNames(SubmissionStatus.NEW, false, false), ["New"]);
    assert.deepEqual(statusTagNames(SubmissionStatus.WAITING, true, true), ["Waiting", "Locked", "On Hold"]);
    assert.deepEqual(statusTagNames(SubmissionStatus.ACCEPTED, false, true), ["Published", "On Hold"]);
    assert.deepEqual(statusTagNames(SubmissionStatus.NEED_ENDORSEMENT, false, false), ["Need Endorsement"]);
});

test("complete submissions move to need-endorsement or waiting; others stay", () => {
    assert.equal(nextStatus(SubmissionStatus.NEW, true, false), SubmissionStatus.NEED_ENDORSEMENT);
    assert.equal(nextStatus(SubmissionStatus.WAITING, true, false), SubmissionStatus.NEED_ENDORSEMENT);
    assert.equal(nextStatus(SubmissionStatus.NEW, true, true), SubmissionStatus.WAITING);
    assert.equal(nextStatus(SubmissionStatus.NEED_ENDORSEMENT, true, true), SubmissionStatus.WAITING);
    assert.equal(nextStatus(SubmissionStatus.ACCEPTED, true, true), null);
    assert.equal(nextStatus(SubmissionStatus.NEW, false, false), null);
    assert.equal(nextStatus(SubmissionStatus.REJECTED, true, false), null);
});
