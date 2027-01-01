import "../testing/nativeStubs.js";
import { test } from "node:test";
import assert from "node:assert/strict";
import { MessageFlags, type MessageCreateOptions, type ButtonInteraction } from "discord.js";
import { ConfigManager } from "../config/ConfigManager.js";
import { fakeGuild } from "../testing/FakeGuild.js";
import type { Submission } from "../submissions/Submission.js";
import { SubmissionConfigs as C } from "../submissions/SubmissionConfigs.js";
import { SubmissionStatus } from "../submissions/SubmissionStatus.js";
import { AuthorType } from "../submissions/Author.js";
import type { Image } from "../submissions/Image.js";
import type { Candidate } from "../submissions/SubmissionState.js";
import type { BoardRow } from "./ReviewBoard.js";
import type { TurnSnapshot } from "./TurnState.js";
import { assignmentView } from "./AssignmentRules.js";
import { reviewCard, reviewPreview } from "./ReviewPreview.js";
import { CHANGE_LINE_LIMIT, changeLine, lastReviewChange, prepareReviewEdit } from "./ReviewChange.js";
import { editNotice } from "../staff/EditNotice.js";

const { PanelSinceButton } = await import("../components/buttons/PanelSinceButton.js");
const { SubmissionAuthors } = await import("../submissions/SubmissionAuthors.js");
const by = "100000000000000016",
    room = "100000000000000017",
    messageId = "100000000000000018";
const file = (id: string, name: string) => ({ id, name, description: "", url: "https://example.invalid/private" }) as Image;

function fixture() {
    const holder = fakeGuild(["panel", "quietBot"]);
    const cfg = new ConfigManager("never-written.json");
    cfg.setConfig(C.STATUS, SubmissionStatus.NEED_ENDORSEMENT);
    const sent: MessageCreateOptions[] = [];
    const order: string[] = [];
    const channel = {
        id: room,
        isSendable: () => true,
        archived: false,
        send: async (options: MessageCreateOptions) => {
            order.push("posted");
            sent.push(options);
            return { id: messageId };
        },
    };
    const sub = {
        getId: () => room,
        getConfigManager: () => cfg,
        getGuildHolder: () => holder,
        getSubmissionChannel: async () => channel,
        getRevisionsManager: () => ({ getCurrentRevision: () => ({ id: "current" }), getDraft: async () => ({ id: "current" }) }),
        save: async (required: boolean) => {
            order.push(required ? "committed" : "saved");
        },
        statusUpdated: async () => {
            order.push("status");
        },
        refreshDraft: async () => {
            order.push("refresh");
        },
    } as unknown as Submission;
    Object.assign(holder, { getSubmissionsManager: () => ({ getSubmission: async () => sub }) });
    return { holder, sub, cfg, channel, sent, order };
}

test("only actual saved edits after setup are announced, once per save even past the temporary question allowance", async () => {
    const { cfg, sub, sent, order } = fixture();
    cfg.setConfig(C.STATUS, SubmissionStatus.NEW);
    const setup = prepareReviewEdit(sub, by, "Files");
    cfg.setConfig(C.ATTACHMENTS, [file("first", "timeline.crea.zip")]);
    await setup();
    cfg.setConfig(C.STATUS, SubmissionStatus.NEED_ENDORSEMENT);
    const untouched = prepareReviewEdit(sub, by, "Files");
    cfg.getConfig(C.ATTACHMENTS)![0].url += "?changed";
    await untouched();
    assert.equal(sent.length, 0);
    const replace = prepareReviewEdit(sub, by, "Files");
    cfg.setConfig(C.ATTACHMENTS, [file("second", "timeline-v2.crea.zip")]);
    await replace();
    assert.deepEqual(order.slice(-3), ["committed", "posted", "saved"]);
    assert.equal(sent[0].content, `<@${by}> replaced ` + "`timeline.crea.zip` with `timeline-v2.crea.zip`.");
    assert.deepEqual(sent[0].allowedMentions, { parse: [], repliedUser: false });
    assert.ok((sent[0].flags as MessageFlags[]).includes(MessageFlags.SuppressNotifications));
    const sameName = prepareReviewEdit(sub, by, "Files");
    cfg.setConfig(C.ATTACHMENTS, [file("third", "timeline-v2.crea.zip")]);
    await sameName();
    assert.match(sent[1].content!, /new copy/);
    for (const change of ["added", "renamed", "description", "reordered", "removed"]) {
        const save = prepareReviewEdit(sub, by, "Files");
        const entries = cfg.getConfig(C.ATTACHMENTS)!;
        if (change === "added") entries.push(file("4", "another.crea.zip"));
        if (change === "renamed") entries[0].name = "renamed.crea.zip";
        if (change === "description") entries[0].description = "sensitive material";
        if (change === "reordered") entries.reverse();
        if (change === "removed") entries.pop();
        await save();
        assert.match(sent.at(-1)!.content!, new RegExp(change));
        assert.doesNotMatch(sent.at(-1)!.content!, /sensitive|https:/);
    }
    assert.equal(sent.length, 7);
    assert.equal(lastReviewChange(sub)?.messageId, messageId);
    assert.doesNotMatch(JSON.stringify(cfg.getConfig(C.REVIEW_CHANGE)), /another|timeline-v2|sensitive/);
});

test("a reviewed selection distinguishes a new copy from a rename, moving a cover and removing a file", () => {
    const {sub, cfg} = fixture();
    const old = file("old", "sorter.litematic"), updated = file("new", old.name);
    const first = file("one", "front.png"), second = file("two", "side.png");
    cfg.setConfig(C.ATTACHMENTS, [old]);
    cfg.setConfig(C.IMAGES, [first, second]);
    const receipt = editNotice(sub, by, {attachments: [updated], images: [second, first]});
    assert.match(receipt.thread, /Uploaded a new copy of `sorter\.litematic`/);
    assert.match(receipt.thread, /Set `side\.png` as the cover/);
    assert.doesNotMatch(receipt.thread, /removed|replaced|added|renamed/i);
    const drop = editNotice(sub, by, {images: [second], attachments: []});
    assert.match(drop.thread, /Removed `sorter\.litematic`/);
    assert.match(drop.thread, /Removed `front\.png`/);
    assert.match(drop.thread, /Set `side\.png` as the cover/);
    const firstCover = editNotice(sub, by, {images: [file("three","new.png"), first, second]});
    assert.equal(firstCover.thread, "added `new.png` as the cover.");
    assert.throws(() => editNotice(sub, by, {attachments: [{...old, url: "https://example.invalid/refreshed"}]}), /no changes/);
});

test("combined notices omit hidden identities, raw captions, alt text, and private instructions", () => {
    const {sub, cfg} = fixture();
    const visible = {type: AuthorType.Unknown, username: "Alex"} as const;
    const hidden = {...visible, username: "Hidden", dontDisplay: true};
    cfg.setConfig(C.AUTHORS, [visible, hidden]);
    cfg.setConfig(C.NAME, "Old title");
    const kept = file("one", "view.png");
    cfg.setConfig(C.IMAGES, [kept]);
    const result = editNotice(sub, by, {
        title: "Short title",
        authors: [{...visible, username: "New designer", reason: "private"}, {...hidden, username: "Secret"}],
        images: [{...kept, alt: "unpublished alt", description: "private caption"}],
    });
    assert.match(result.thread, /Old title.*Short title/);
    assert.match(result.thread, /Credited `New designer`/);
    assert.match(result.thread, /Removed credit for `Alex`/);
    assert.match(result.thread, /description of `view\.png`/);
    assert.match(result.thread, /alt text for `view\.png`/);
    assert.doesNotMatch(JSON.stringify(result), /private|Secret|Hidden|unpublished|https?:/);
});

test("large reviewed selections fit a single notice and a complete catch-up line with no cut-off markup", () => {
    const {sub, cfg} = fixture();
    const batch = (name: string, size: number, ext: string) => Array.from({length: size}, (_, i) =>
        file(name + i, name + i + "-`\n\u202e" + "🟦".repeat(120) + ext));
    cfg.setConfig(C.ATTACHMENTS, batch("old",10,".litematic"));
    cfg.setConfig(C.IMAGES, batch("before",5,".png"));
    const change = editNotice(sub, by, {
        attachments: batch("new",10,".litematic"), images: batch("after",5,".png"),
    }, messageId);
    const line = changeLine({subject: change.subject, at: 1, by, summary: change.summary});
    const thread = `<@${by}> ` + change.thread;
    assert.ok(thread.length <= 2000);
    assert.ok(line.length <= CHANGE_LINE_LIMIT);
    assert.doesNotMatch(line, /https?:|\n/);
    assert.match(thread, /Source message/);
    assert.match(thread, /new9.*\.litematic/);
    assert.match(thread, /old9.*\.litematic/);
    assert.match(thread, /after4.*\.png/);
    assert.match(thread, /before4.*\.png/);
    assert.match(line, /10 files/);
    for (const value of [line,thread]) {
        assert.doesNotMatch(value, /\u202e|[\ud800-\udfff]|\uFFFD/u);
        assert.equal((value.match(/`/g) ?? []).length % 2, 0);
    }
});

test("a channel migration with dropped tags is one change, and hidden credits, alt text and notes stay private", async () => {
    const { cfg, sub, sent } = fixture();
    cfg.setConfig(C.TAGS, [
        { id: "a", name: "Tested" },
        { id: "b", name: "Stays" },
    ]);
    cfg.setConfig(C.ARCHIVE_CHANNEL_ID, "100000000000000011");
    const move = prepareReviewEdit(sub, by, "Channel");
    cfg.setConfig(C.ARCHIVE_CHANNEL_ID, "100000000000000012");
    cfg.setConfig(C.TAGS, [{ id: "c", name: "Stays" }]);
    await move();
    assert.equal(sent.length, 1);
    assert.match(sent[0].content!, /from <#.*11> to <#.*12> and removed the .Tested. tag/);
    assert.doesNotMatch(sent[0].content!, /Stays/);
    const authors = prepareReviewEdit(sub, by, "Credits");
    cfg.setConfig(C.AUTHORS, [{ type: AuthorType.Unknown, username: "secret", dontDisplay: true, reason: "private" }]);
    await authors();
    assert.match(sent[1].content!, /author credits/);
    const tags = prepareReviewEdit(sub, by, "Tags");
    cfg.setConfig(C.TAGS, [{ id: "d", name: "Verified" }]);
    await tags();
    assert.match(sent[2].content!, /Verified.*Stays/);
    cfg.setConfig(C.IMAGES, [file("4", "preview.png")]);
    const save = prepareReviewEdit(sub, by, "Images");
    cfg.getConfig(C.IMAGES)![0].alt = "secret description";
    await save();
    assert.match(sent[3].content!, /alt text.*preview.png/);
    const rename = prepareReviewEdit(sub, by, "Images");
    cfg.getConfig(C.IMAGES)![0].name = "`\n@everyone" + "🦙".repeat(3000) + ".png";
    await rename();
    assert.ok(sent[4].content!.length < 300);
    assert.ok(sent[4].content!.endsWith(".png`."));
    assert.doesNotMatch(sent[4].content!, /\n|\uFFFD/);
    assert.doesNotMatch(JSON.stringify(sent), /secret|private/);
    const titles = new SubmissionAuthors(sub);
    await titles.rename("old", "new", by);
    await titles.rename("old", "new", null);
    assert.equal(sent.length, 6);
    assert.match(sent[5].content!, /renamed the submission from .old. to .new./);
});

test("muted threads still show edits on the board, failed saves never send, and failed Discord sends keep the saved edit", async () => {
    const { cfg, sub, sent, channel } = fixture();
    cfg.setConfig(C.QUIET, true);
    const save = prepareReviewEdit(sub, by, "Files");
    cfg.setConfig(C.ATTACHMENTS, [file("5", "file.zip")]);
    await save();
    assert.equal(sent.length, 0);
    const previous = lastReviewChange(sub);
    assert.equal(previous?.subject, "Files");
    assert.equal(previous?.messageId, undefined);
    cfg.setConfig(C.QUIET, false);
    const failed = prepareReviewEdit(sub, by, "Images");
    cfg.setConfig(C.IMAGES, [file("4", "image.png")]);
    const original = sub.save;
    sub.save = async () => {
        throw Error("could not save");
    };
    await assert.rejects(failed(), /could not save/);
    assert.equal(sent.length, 0);
    assert.equal(lastReviewChange(sub), previous);
    sub.save = original;
    channel.send = async () => {
        throw Error("offline");
    };
    const edit = prepareReviewEdit(sub, by, "Images");
    cfg.setConfig(C.IMAGES, []);
    await edit();
    assert.match(lastReviewChange(sub)!.summary, /removed/);
    assert.equal(lastReviewChange(sub)!.messageId, undefined);
});

test("a confirmed older upload is new to a reviewer at adoption, even when the draft token is unchanged", async () => {
    const { cfg, sub, holder, sent } = fixture();
    cfg.setConfig(C.LAST_LOOKED, { [by]: { at: 100, revisionId: "current" } });
    const old = {
        state: "adopted",
        at: 10,
        name: "new.zip",
        replaced: "previous.zip",
        decidedAt: 150,
        decidedBy: by,
        kind: "crea",
    } as Candidate;
    cfg.setConfig(C.CANDIDATES, [old, { ...old, state: "dismissed", decidedAt: 200 }]);
    const change = lastReviewChange(sub)!;
    assert.equal(change.at, 150);
    assert.match(changeLine(change), /previous.zip.*new.zip/);
    const seen = () => assignmentView(by, [], cfg.getConfig(C.LAST_LOOKED), "current", change.at).seen;
    assert.equal(seen(), "changed");
    const preview = reviewPreview(sub, { currentRevision: { at: 10 }, reviewChange: { ...change, messageId } } as TurnSnapshot);
    const card = reviewCard(
        { preview, name: "Demo", line: "Needs review", turn: "reviewers", waitingSince: 10 } as BoardRow,
        150
    );
    assert.ok(
        card.text.includes(
            `[Files updated](<https://discord.com/channels/${holder.getGuildId()}/${room}/${messageId}>)`
        )
    );
    const replies: string[] = [];
    const interaction = {
        channelId: room,
        user: { id: by },
        deferred: true,
        deferReply: async () => {},
        editReply: async (reply: unknown) => replies.push(JSON.stringify(reply)),
    } as unknown as ButtonInteraction;
    await new PanelSinceButton().execute(holder, interaction);
    assert.match(replies[0], /previous.zip.*new.zip/);
    assert.equal(seen(), "current");
    await new PanelSinceButton().execute(holder, interaction);
    assert.match(replies[1], /Nothing has changed/);
    assert.equal(sent.length, 0);
});

test("raw attachment links preserve Discord signatures, show just the saved alias and never enter the edit record", async () => {
    const { cfg, sub, sent } = fixture();
    const raw = `https://cdn.discordapp.com/attachments/${room}/100000000000000021/timeline.zip?ex=00112233&is=0123&hm=ff&`;
    const other = `https://media.discordapp.net/attachments/${room}/100000000000000022/two%20words.crea.zip?ex=123&hm=abc`;
    const one = { ...file("1", "timeline.crea.zip"), url: raw };
    const two = { ...file("2", "two words.crea.zip"), url: other };
    const prefix = `<@${by}> `;
    const set = async (files: Image[]) => {
        const save = prepareReviewEdit(sub, by, "Files");
        cfg.setConfig(C.ATTACHMENTS, files);
        await save();
        assert.doesNotMatch(JSON.stringify(cfg.getConfig(C.REVIEW_CHANGE)), /https?:|hm=|cdn\.discordapp/);
        return sent.at(-1)!.content;
    };
    assert.equal(await set([one]), prefix + "added " + raw + " (timeline.crea.zip)");
    assert.equal(await set([two]), prefix + "replaced " + raw + " (timeline.crea.zip) with " + other);
    assert.equal(
        await set([{ ...two, name: "indicator-test.crea.zip", description: "A note" }]),
        prefix + "renamed " + other + " to `indicator-test.crea.zip` and updated its description"
    );
    assert.equal(await set([]), prefix + "removed " + other + " (indicator-test.crea.zip)");
    const both = await set([one, two]);
    assert.equal(both, prefix + "added " + raw + " (timeline.crea.zip) · " + other);
    const reorder = await set([two, one]);
    assert.equal(reorder, prefix + "reordered " + other + " · " + raw + " (timeline.crea.zip)");
    const image = prepareReviewEdit(sub, by, "Images");
    const imageUrl = raw.replace("timeline.zip", "preview.png");
    cfg.setConfig(C.IMAGES, [{ ...file("3", "preview.png"), url: imageUrl, processedUrl: "https://example.invalid/token" }]);
    await image();
    assert.equal(sent.at(-1)?.content, prefix + "added " + imageUrl);
});

test("long and mixed upload notices prefer new downloads and never split a URL or expose a non-Discord target", async () => {
    const { cfg, sub, sent } = fixture();
    const attachment = (i: number, chars: number) => ({
        ...file(String(i), i + ".zip"),
        url: `https://cdn.discordapp.com/attachments/${room}/1000000000000000${i}/${i}.zip?hm=` + "a".repeat(chars),
    });
    const older = attachment(1, 1500),
        next = attachment(2, 1500);
    cfg.setConfig(C.ATTACHMENTS, [older]);
    const save = prepareReviewEdit(sub, by, "Files");
    cfg.setConfig(C.ATTACHMENTS, [next]);
    await save();
    assert.equal(sent[0].content, "<@" + by + "> replaced `1.zip` with " + next.url);
    const multi = prepareReviewEdit(sub, by, "Files");
    const many = Array.from({ length: 9 }, (_, i) => attachment(i + 3, 300));
    cfg.setConfig(C.ATTACHMENTS, [...many, file("private", "other.zip")]);
    await multi();
    const contents = sent[1].content!;
    assert.ok(contents.length <= 2000);
    const links = contents.match(/https:\/\/\S+/g) ?? [];
    assert.ok(links.length > 0 && links.every((url) => many.some((f) => f.url === url)));
    assert.doesNotMatch(contents, /example.invalid/);
    assert.match(contents, /and \d+ more/);
    const huge = prepareReviewEdit(sub, by, "Images");
    cfg.setConfig(C.IMAGES, [attachment(20, 2100)]);
    await huge();
    assert.equal(sent[2].content, "<@" + by + "> added `20.zip`.");
});
test("the assigned editor's private return card survives unrelated clicks and failed delivery, then expands once", async () => {
    const {editorCatchUp, detailVisit} = await import("./EditorCatchUp.js");
    const {incidentalLook} = await import("../submissions/sections/LastLooked.js");
    const {GuildConfigs} = await import("../config/GuildConfigs.js");
    const {holder, cfg, sub, order} = fixture();
    Object.assign(sub, {run: async () => {}});
    holder.getConfigManager().setConfig(GuildConfigs.BOT_FEATURES, ["panel", "editorAssignments", "messageMenu"]);
    cfg.setConfig(C.ASSIGNED_EDITOR, by);
    const previous = {at: 100, revisionId: "current"};
    cfg.setConfig(C.LAST_LOOKED, {[by]: previous});
    cfg.setConfig(C.REVIEW_CHANGE, {at: 250, by: null, messageId, subject: "Files", summary: "replaced the sorter"});
    cfg.setConfig(C.FEEDBACK, [{id: "item", kind: "question", authorId: by, messageId, source: "person", text: "Version?",
        state: "open", at: 210, addressedTo: "author"}]);
    incidentalLook(sub, by);
    assert.equal(editorCatchUp(sub, "other"), undefined);
    const response = editorCatchUp(sub, by, 300);
    assert.match(response!.text, /Since you looked[\s\S]*replaced the sorter[\s\S]*1 new feedback/);
    assert.ok(response!.text.includes("/" + room + "/" + messageId));
    assert.deepEqual(cfg.getConfig(C.LAST_LOOKED)[by], previous);
    assert.deepEqual(order, []);
    const retry = editorCatchUp(sub, by, 305);
    await retry!.delivered();
    await response!.delivered();
    assert.deepEqual(order, ["saved"]);
    assert.equal(cfg.getConfig(C.LAST_LOOKED)[by].at, 305);
    assert.equal(editorCatchUp(sub, by, 309), undefined);
    const details = detailVisit(sub, by, 310);
    assert.equal(details.previous?.at, 100);
    await details.delivered();
    assert.equal(detailVisit(sub, by, 315).previous?.at, 310);
});

test("a visit before assignment cannot leave an editor permanently awaiting their first look", async () => {
    const { editorCatchUp } = await import("./EditorCatchUp.js");
    const { GuildConfigs } = await import("../config/GuildConfigs.js");
    const { sub, holder, cfg } = fixture();
    let redraws = 0;
    Object.assign(sub, { run: async () => { redraws++; } });
    holder.getConfigManager().setConfig(GuildConfigs.BOT_FEATURES, ["panel", "editorAssignments"]);
    cfg.setConfig(C.LAST_LOOKED, { [by]: { at: 100, revisionId: "current" } });
    cfg.setConfig(C.ASSIGNED_EDITOR, by);
    cfg.setConfig(C.EDITOR_HISTORY, [{ by: "bot", at: 200, from: null, to: by, action: "automatic" }]);
    const state = () => assignmentView(by, cfg.getConfig(C.EDITOR_HISTORY), cfg.getConfig(C.LAST_LOOKED), "current").seen;
    assert.equal(state(), "new");
    const brief = editorCatchUp(sub, by, 300);
    assert.match(brief?.text ?? "", /first look/i);
    await brief!.delivered();
    assert.equal(state(), "current");
    assert.equal(redraws, 1);
    assert.equal(editorCatchUp(sub, by, 400), undefined);
});

test("Since you looked expands the same Crea finding as More and respects disabled feedback and file features", async () => {
    const { editorCatchUp } = await import("./EditorCatchUp.js");
    const { GuildConfigs } = await import("../config/GuildConfigs.js");
    const { sub, holder, cfg } = fixture();
    Object.assign(sub, { run: async () => {} });
    holder.getConfigManager().setConfig(GuildConfigs.BOT_FEATURES, ["panel", "editorAssignments"]);
    holder.getConfigManager().setConfig(GuildConfigs.CREA_FEATURES, ["testWithCrea"]);
    cfg.setConfig(C.ASSIGNED_EDITOR, by);
    cfg.setConfig(C.LAST_LOOKED, { [by]: { at: 100, revisionId: "current" } });
    cfg.setConfig(C.CANDIDATES, [{ at: 200, name: "disabled.zip", state: "open" } as Candidate]);
    cfg.setConfig(C.FEEDBACK, [{ id: "item", kind: "question", authorId: by, messageId, source: "agent",
        text: "Disabled feedback", state: "open", at: 210, addressedTo: "author" }]);
    cfg.setConfig(C.CREA_FINDING_NOTICES, { item: { message: messageId, stamp: "1" } });
    const brief = editorCatchUp(sub, by);
    assert.match(brief?.text ?? "", /1 new Crea finding/);
    assert.doesNotMatch(brief!.text, /file waiting|new feedback/);
    await brief!.delivered();
    const replies: string[] = [];
    const interaction = {
        channelId: room, user: { id: by }, deferred: true, deferReply: async () => {},
        editReply: async (reply: unknown) => replies.push(JSON.stringify(reply)),
    } as unknown as ButtonInteraction;
    await new PanelSinceButton().execute(holder, interaction);
    assert.match(replies[0], /1 new Crea finding/);
    assert.ok(replies[0].includes("/" + room + "/" + messageId));
    assert.doesNotMatch(replies[0], /Disabled feedback|disabled.zip|Nothing has changed/);
    await new PanelSinceButton().execute(holder, interaction);
    assert.match(replies[1], /Nothing has changed/);
});

test("a draft arriving during delivery is still unread on the next visit", async () => {
    const { sub, holder, cfg } = fixture();
    let id = "current";
    Object.assign(sub, {getRevisionsManager: () => ({
        getCurrentRevision: () => ({ id }), getDraft: async () => ({id, timestamp: 300}),
    })});
    cfg.setConfig(C.LAST_LOOKED, { [by]: { at: 100, revisionId: id } });
    const replies: string[] = [];
    const interaction = {
        channelId: room, user: { id: by }, deferred: true, deferReply: async () => {},
        editReply: async (reply: unknown) => { replies.push(JSON.stringify(reply)); id = "newer"; },
    } as unknown as ButtonInteraction;
    await new PanelSinceButton().execute(holder, interaction);
    assert.match(replies[0], /Nothing has changed/);
    assert.equal(cfg.getConfig(C.LAST_LOOKED)[by].revisionId, "current");
    await new PanelSinceButton().execute(holder, interaction);
    assert.match(replies[1], /draft changed/);
    assert.equal(cfg.getConfig(C.LAST_LOOKED)[by].revisionId, "newer");
});
