/** Local presentation fixtures. Build the very same Discord payloads as the live handlers, without connecting. */
import "./nativeStubs.js";
import { type GuildMember } from "discord.js";
import { fakeGuild } from "./FakeGuild.js";
import { GuildConfigs } from "../config/GuildConfigs.js";
import { SubmissionStatus } from "../submissions/SubmissionStatus.js";
import { RevisionType } from "../submissions/Revision.js";
import { AuthorType } from "../submissions/Author.js";
import { SubmissionConfigs as C } from "../submissions/SubmissionConfigs.js";
import { ConfigManager } from "../config/ConfigManager.js";
import type { Submission } from "../submissions/Submission.js";
import { Job } from "../staff/Jobs.js";
import type { BoardRow } from "../review/ReviewBoard.js";
import type { Session } from "../conversation/ImportPreview.js";
import { page } from "../ui/Design.js";
import { BOT_FEATURES, type BotFeature } from "../features/Features.js";

export async function designExamples(art = true) {
    const { boardCard, boardPages } = await import("../review/BoardMessage.js");
    const { settingsPage, preparePreference } = await import("../preferences/Preferences.js");
    const { changePreview } = await import("../staff/Assistant.js");
    const { editPreview, reviewEdit } = await import("../staff/EditReview.js");
    const { workloads, workloadPage } = await import("../review/QueueClaims.js");
    const { queuePage } = await import("../review/ReviewQueue.js");
    const { candidatesView } = await import("../candidates/CandidatesView.js");
    const { feedbackPage } = await import("../agent/FeedbackView.js");
    const { pendingPage } = await import("../agent/PendingView.js");
    const { importGuide } = await import("../conversation/ImportPreview.js");
    const { StarterEmbed } = await import("../embed/StarterEmbed.js");
    const { renderPanelSections } = await import("../submissions/PanelSections.js");
    const { submissionFilesPage } = await import("../submissions/sections/SubmissionFiles.js");
    const { reviewDetails } = await import("../submissions/sections/ReviewDetails.js");
    const { jobPage } = await import("../staff/JobControls.js");
    const { staffHome } = await import("../staff/StaffHome.js");
    const { briefPage } = await import("../review/Brief.js");
    const { testingPage } = await import("../components/buttons/TestWithCreaButton.js");
    const { preview, cancelled } = await import("../conversation/ImportPreview.js");
    const { directNotice } = await import("../notify/DirectNotice.js");
    const holder = fakeGuild(Object.keys(BOT_FEATURES) as BotFeature[]);
    holder.getConfigManager().setConfig(GuildConfigs.CREA_FEATURES, ["testWithCrea"]);
    const guild = holder.getGuildId(),
        me = "100000000000000100",
        room = "100000000000000101",
        channel = "100000000000000102";
    const now = Date.now(),
        day = 86400000;
    const channelUrl = `https://discord.com/channels/${guild}/${room}`;
    const user = { id: me, permissions: { has: () => false } } as unknown as GuildMember;
    const activity = new Job(holder, { kind: "Conversation import", owner: me, channel: room });
    const scan = new Job(holder, { kind: "Archive health", channel });
    scan.progress("Checking references", 18, 30);
    activity.status = "waiting";
    activity.stage = "Choosing source";
    const rows: BoardRow[] = ["One-bit indicator", "Overflow detector", "Silent item filter"].map(
        (name, i) =>
            ({
                id: room + i,
                name,
                url: channelUrl,
                category: "RC",
                turn: "reviewers",
                involved: [],
                needsEndorsement: true,
                reviewed: !!i,
                suggestions: [],
                line: "Needs one endorsement",
                waitingSince: now - (9 - 4 * i) * day,
                claim: { revision: room, stamp: "none:0" },
                assignment: { id: i === 1 ? me : null, seen: "new", since: i === 1 ? now - day : null },
            }) as BoardRow
    );
    const session: Session = {
        job: activity,
        origin: { by: me, id: room, content: "" },
        range: { source: channel },
        scanned: [],
        posts: [],
        grouping: "heading",
        created: 0,
        reused: 0,
        page: 0,
        version: 1,
        busy: false,
        prompt: "",
    };
    const data: Record<string, unknown> = {};
    data["Staff tools"] = await page(staffHome(holder), art);
    data["Review brief"] = await page(
        briefPage({
            rows,
            now,
            viewer: me,
            staffTools: true,
            assignments: true,
            guides: ["RC", "SS"],
            charter: "Check the stated version and ask for a repeatable way to confirm the result.",
        }),
        art
    );
    data["Active jobs"] = await page(jobPage([activity, scan], user, "list", 1), art);
    data["No active jobs"] = await page(jobPage([], user, "list", 1), art);
    data["Choose a source"] = await page(preview(session), art);
    data["Cancellation"] = await page(cancelled(session), art);
    session.posts = rows.map((row, i) => ({
        title: row.name,
        skip: i === 1,
        rows: Array.from({ length: 4 - i }, (_, j) => ({
            id: String(BigInt(room) + BigInt(100 * i + j)),
            channel,
            at: now,
            digest: "",
            label: "",
            files: j ? 0 : 1,
            device: j === 0,
        })),
    }));
    session.scanned = [{ channel, rows: session.posts.flatMap((p) => p.rows) }];
    data["Import preview"] = await page(preview(session, "Does each group belong in one submission?"), art);
    const config = new ConfigManager("illustration-never-written.json");
    Object.assign(holder, { getBot: () => ({ getCreaGrantKey: () => ({}) }) });
    const thread = { name: rows[0].name, guildId: guild, id: room, ownerId: me };
    let drafted = false;
    const submission = {
        getId: () => room,
        getGuildHolder: () => holder,
        getConfigManager: () => config,
        getSubmissionChannel: async () => thread,
        areEndorsersRequired: () => true,
        getRequiredEndorsementsCount: () => 2,
        isPublishable: () =>
            [SubmissionStatus.ACCEPTED, SubmissionStatus.WAITING, SubmissionStatus.RETRACTED].includes(
                config.getConfig(C.STATUS)
            ),
        getRevisionsManager: () => ({
            getCurrentRevision: () => (drafted ? { id: "1" } : null),
            getRevisionById: async () => ({ messageIds: [channel], timestamp: now - day }),
        }),
    } as unknown as Submission;
    const balance = { state: "open", submission: 200 } as const;
    const panel = async () => (await StarterEmbed.create(submission)).payload(art);
    data["New submission"] = await panel();
    config.setConfig(C.PENDING_CHANGES, [
        {
            id: "opening",
            forUser: me,
            requestedBy: "agent",
            at: now,
            summary: "AI filled the checklist",
            kind: "checklist",
            reasons: {},
            authors: [{ type: AuthorType.Unknown, username: "Sol" }],
            attachmentIds: ["1"],
        },
    ]);
    const suggested = await panel();
    config.setConfig(C.PENDING_CHANGES, []);
    config.setConfig(C.AUTHORS, [{ type: AuthorType.Unknown, username: "Sol" }]);
    const choosingChannel = await panel();
    config.setConfig(C.ARCHIVE_CHANNEL_ID, channel);
    const halfway = await panel();
    config.setConfig(C.STARTER_ZIPS, {
        sample: { name: "timeline.crea.zip", summary: "Crea · Light · 1 timeline · up to tick 3" },
    });
    config.setConfig(C.TAGS, [{ id: "1", name: "Indicator" }]);
    const uploaded = await panel();
    config.setConfig(C.IMAGES, [{ name: "preview.png", url: "https://example.invalid/preview.png", size: 15023 }] as never);
    const choosingAttachments = await panel();
    config.setConfig(C.ATTACHMENTS, [
        {
            name: "indicator.litematic",
            url: "https://example.invalid/indicator.litematic",
            canDownload: true,
            size: 412,
            litematic: { size: "2×2×1" },
        },
        {
            name: "timeline.crea.zip",
            url: "https://example.invalid/timeline.crea.zip",
            canDownload: true,
            size: 1385,
            creaSessions: [{ shape: "Light", timelines: 1, maxTick: 3 }],
        },
    ] as never);
    const preparingDraft = await panel();
    drafted = true;
    const reviewers = ["Rae", "Fin"].map((username, i) => ({
        type: AuthorType.DiscordExternal as const,
        username,
        id: room + i,
        iconURL: "",
    }));
    config.setConfig(C.ENDORSERS, reviewers.slice(0, 1));
    config.setConfig(C.STATUS, SubmissionStatus.NEED_ENDORSEMENT);
    config.setConfig(C.ASSIGNED_EDITOR, me);
    data["Submission in review"] = await panel();
    data["Post tools"] = await page(
        reviewDetails(submission, await renderPanelSections(submission), {
            edit: true,
            publish: true,
            staff: true,
            author: true,
        }, balance),
        art
    );
    const { creditLine } = await import("../crea/TestingCredits.js");
    data["Test with Crea"] = await page(
        testingPage("https://example.invalid", Math.floor(now / 1000) + 900, creditLine(balance)), art
    );
    config.setConfig(C.ON_HOLD, true);
    config.setConfig(C.HOLD_REASON, "Check whether the lamp still switches off after a chunk reload.");
    const held = await panel();
    config.setConfig(C.ON_HOLD, false);
    config.setConfig(C.ENDORSERS, reviewers);
    config.setConfig(C.STATUS, SubmissionStatus.WAITING);
    data["Ready to publish"] = await panel();
    config.setConfig(C.STATUS, SubmissionStatus.REJECTED);
    config.setConfig(C.REJECTION_REASON, "This duplicates an existing design.");
    data["Rejected submission"] = await panel();
    config.setConfig(C.STATUS, SubmissionStatus.RETRACTED);
    config.setConfig(C.RETRACTION_REASON, "An issue was found during the overflow test.");
    data["Retracted post"] = await panel();
    const retractedTools = await page(
        reviewDetails(submission, await renderPanelSections(submission), {
            edit: true,
            author: true,
            staff: true,
            publish: true,
        }),
        art
    );
    data["Assignment DM"] = await directNotice("assignment", "You were assigned to review **One-bit indicator**.", channelUrl);
    data["Choosing tags"] = halfway;
    data["Uploaded session"] = uploaded;
    data["Open files"] = await page(await submissionFilesPage(submission), art);
    data["On hold"] = held;
    config.setConfig(C.STATUS, SubmissionStatus.ACCEPTED);
    config.setConfig(C.POST, { threadURL: channelUrl } as never);
    data["Published"] = await panel();
    data["Import examples"] = await page(importGuide(), art);
    config.setConfig(C.STATUS, SubmissionStatus.NEED_ENDORSEMENT);
    config.setConfig(C.FEEDBACK, [
        {
            id: "feedback1",
            kind: "question",
            text: "Does this work when the lamp faces north?",
            authorId: me,
            messageId: room,
            at: now - day,
            addressedTo: "author",
            state: "open",
            source: "person",
        },
        {
            id: "feedback2",
            kind: "feedback",
            text: "Include a close-up of the wiring.",
            authorId: me,
            messageId: room,
            at: now - day,
            addressedTo: "author",
            state: "resolved",
            source: "person",
        },
    ]);
    config.setConfig(C.PENDING_CHANGES, [
        {
            id: "pending1",
            forUser: me,
            requestedBy: me,
            at: now,
            summary: "Credit both designers",
            kind: "authors",
            add: [{ type: AuthorType.Unknown, username: "Nova" }],
            remove: [],
        },
    ]);
    config.setConfig(C.CANDIDATES, [
        {
            id: "100000000000000101:100000000000000103",
            messageId: room,
            authorId: me,
            authorName: "Alex",
            at: now,
            name: "indicator-v2.litematic",
            url: "https://example.invalid/indicator-v2.litematic",
            contentType: "application/octet-stream",
            size: 462,
            kind: "schematic",
            fromEditor: true,
            note: "Fixes a missing block in the lamp circuit.",
            relation: "fix",
            state: "open",
        },
    ]);
    config.setConfig(C.AGENT, { tokens: 0, reviewedRevisionId: "1", review: ["Which versions did you test?"] });
    const allParts = await renderPanelSections(submission);
    const busyTools = await page(
        reviewDetails(submission, allParts, { edit: true, author: true, staff: true, publish: true }),
        art
    );
    const viewerTools = await page(
        reviewDetails(submission, allParts, { edit: false, author: false, staff: false, publish: false }),
        art
    );
    config.setConfig(C.AGENT, null);
    data["Review feedback"] = await page(feedbackPage(submission), art);
    data["Pending changes"] = await page(await pendingPage(submission, me, true), art);
    data["Posted files"] = await page(candidatesView(submission, { page: 0 }, true), art);
    data["Feedback requested"] = await panel();
    data["Review queue"] = await page(
        queuePage(rows, { filter: "all", number: 1 }, now, () => true),
        art
    );
    data["Editor workload"] = await page(
        workloadPage(workloads([me, room + "0", room + "1"], rows, { [me]: 3, [room + "0"]: 0 }, now), 2, false, 1),
        art
    );
    data["Staff confirmation"] = changePreview(
        { action: "hold", text: "Check whether the reset delay changes after a reload." },
        { submission, channel: thread as never, manage: true },
        "sample",
        me,
        now + 600_000
    );
    data["History lookup"] = {
        components: [],
        content: `The original reset delay was **17 ticks**. [See the test notes](${channelUrl}/${channel})`,
        allowedMentions: { parse: [] },
    };
    data["Your settings"] = await page(
        settingsPage({
            assignments: { limit: 3, open: 2, resume: null, rotation: false },
            digest: true,
            helper: true,
            contact: true,
            subscriptions: [channel],
        }),
        art
    );
    const setting = { setting: "capacity", limit: 0 } as const;
    const reviewer = { ...user, roles: { cache: new Set(["editor"]) } } as unknown as GuildMember;
    holder.getConfigManager().setConfig(GuildConfigs.EDITOR_ROLE_IDS, ["editor"]);
    data["Pause assignments"] = changePreview(
        { action: "personal", preference: setting },
        undefined,
        "sample",
        me,
        now + 600_000,
        await preparePreference(holder, reviewer, setting)
    );
    const boardOptions = { assignments: true, workload: true, art };
    const simple: BoardRow[] = ["One-bit indicator", "Silent item filter"].map((name, i) => ({
        ...rows[0],
        id: room + i,
        name,
        category: i ? "IS" : "RC",
        url: `https://discord.com/channels/${guild}/${room}${i}`,
        preview: {
            image: i ? undefined : `https://cdn.discordapp.com/attachments/${room}/${channel}/preview.png`,
            designers: [i ? "Nova" : "Sol"],
            tags: [i ? "Tileable" : "Compact"],
            files: i ? "3 × 5 × 2" : "2 × 2 × 1  ·  1 Crea session",
            description: i ? "Filters one item type without a clicking dropper." : "A lever switches the adjacent lamp.",
            draft: `https://discord.com/channels/${guild}/${room}${i}/${channel}`,
            checklist: `https://discord.com/channels/${guild}/${room}${i}/${room}`,
        },
        waitingSince: now - (23 - i * 10) * 3600000,
        line: "Needs 1 more endorsement · then the author can publish",
    }));
    const busy: BoardRow[] = [
        "Meadow clock",
        "Storage bus",
        "Silent item filter",
        "Signal strength reader",
        "Minecart pickup",
        "Pulse divider",
        "Door lock",
        "Lantern array",
        "Auto loader",
    ].map((name, i) => ({
        ...simple[i % 2],
        url: `https://discord.com/channels/${guild}/${room}${i}`,
        preview: { ...simple[i % 2].preview, image: undefined, description: undefined },
        id: room + i,
        name,
        category: ["RC", "IS", "SS"][i % 3],
        line:
            i === 3
                ? "On hold by an editor: check the reset state"
                : i % 3 !== 1
                  ? simple[0].line
                  : "Needs 2 more endorsements · then the author can publish",
        turn: i === 3 ? "editor" : "reviewers",
        waitingSince: now - (9 - i) * day,
        assignment: { id: i % 3 === 1 ? null : me, seen: i === 2 ? "changed" : "new", since: now - day },
        suggestions: i === 1 ? [{ kind: "tag", text: "Add the Tileable tag", evidence: "", id: "one" }] : [],
    }));
    data["Review board"] = await boardCard(simple, now, [], boardOptions);
    const stack = await boardPages(busy, now, [{ title: "Archive health", lines: ["2 reported problems"] }], boardOptions);
    data["Busy review board"] = stack[0];
    data["Empty review board"] = await boardCard([], now, [], boardOptions);
    data["Suggested answers"] = suggested;
    data["Review board continued"] = stack[1];
    const { uploadQuestion } = await import("../candidates/UploadPrompt.js");
    const upload = (id: string, name: string) =>
        `https://cdn.discordapp.com/attachments/${room}/${id}/${name}?ex=1234&is=4567&hm=example`;
    const batch = "100000000000000103";
    config.setConfig(C.PENDING_CHANGES, []);
    config.setConfig(C.FEEDBACK, []);
    config.setConfig(C.ENDORSERS, []);
    config.setConfig(C.POST, null);
    config.setConfig(C.ASSIGNED_EDITOR, "");
    config.setConfig(C.AUTHORS, [{ type: AuthorType.DiscordInGuild, id: me, displayName: "Sol", username: "sol", iconURL: "" }]);
    config.setConfig(C.TAGS, [{ id: "1", name: "Tested & Functional" }]);
    config.setConfig(C.IMAGES, [{ name: "preview.png", url: upload("100000000000000110", "preview.png"), size: 424 }] as never);
    config.setConfig(C.ATTACHMENTS, [
        {
            id: "100000000000000111",
            name: "indicator.litematic",
            url: upload("100000000000000111", "indicator.litematic"),
            canDownload: true,
            size: 412,
            litematic: { size: "2x2x1", version: "26.4.1" },
        },
        {
            id: "100000000000000112",
            name: "timeline.crea.zip",
            url: upload("100000000000000112", "timeline.zip"),
            canDownload: true,
            size: 1385,
            creaSessions: [{ shape: "Light", timelines: 1, maxTick: 3, appVersion: "0.0.2", scriptFiles: 0 }],
        },
    ] as never);
    const base = config.getConfig(C.CANDIDATES)[0];
    config.setConfig(
        C.CANDIDATES,
        [
            { name: "timeline-v2.crea.zip", kind: "crea", summary: "Crea 0.0.2 · Light · 1 timeline · up to tick 3" },
            { name: "world.zip", kind: "world", summary: "World download · MC 1.21.1" },
            { name: "notes.zip", kind: "zip", summary: "ZIP archive" },
        ].map(({ name, kind, summary }, i) => ({
            ...base,
            id: `${batch}:10000000000000012${i}`,
            messageId: batch,
            name,
            summary,
            url: upload(`10000000000000012${i}`, name),
            kind,
            note: "",
            contentType: "application/zip",
            size: [1203, 821, 155][i],
        })) as never
    );
    Object.assign(submission, { getRequiredEndorsementsCount: () => 1 });
    data["Checklist with uploads"] = await panel();
    data["Upload question"] = uploadQuestion(batch, true);
    data["Choose files"] = await page(candidatesView(submission, { messageId: batch }, true), art);
    data["Submission downloads"] = await page(await submissionFilesPage(submission), art);
    data["Retracted post tools"] = retractedTools;
    data["Post tools with suggestions"] = busyTools;
    data["Read-only post tools"] = viewerTools;
    config.setConfig(C.FEEDBACK, [
        {
            id: "lever",
            kind: "question",
            text: "Can the lever go on the other side?",
            authorId: me,
            messageId: "100000000000000116",
            addressedTo: "author",
            source: "person",
            state: "open",
            at: now - day,
        },
        {
            id: "test",
            kind: "feedback",
            text: "Check the lamp after reloading the world.",
            authorId: me,
            messageId: "100000000000000117",
            addressedTo: "reviewers",
            source: "person",
            state: "open",
            at: now,
        },
        {
            id: "done",
            kind: "question",
            text: "Where is the schematic?",
            authorId: me,
            messageId: "100000000000000118",
            addressedTo: "author",
            source: "person",
            state: "resolved",
            at: now,
        },
    ]);
    data["Checklist with feedback"] = await panel();
    const { RevisionEmbed } = await import("../embed/RevisionEmbed.js");
    Object.assign(holder, { getSchemaStyles: () => ({}) });
    config.setConfig(C.IMAGES, [{ name: "preview.png", url: upload(channel, "preview.png") }] as never);
    const before = "Two stone blocks support the lever and lamp.";
    const after = "Two stones support the lever and lamp.";
    const draft = await RevisionEmbed.render(submission, {
        id: "1",
        type: RevisionType.Manual,
        messageIds: [channel],
        timestamp: now,
        parentRevision: null,
        records: { description: "A lever switches the adjacent lamp. " + before },
        styles: {},
        references: [],
    });
    data["Submission draft"] = { embeds: draft.embeds, components: [draft.row], allowedMentions: { parse: [] } };
    data["Suggested edit"] = editPreview(reviewEdit(
        { submission, channel: thread as never, manage: true },
        { action: "suggest", wording: { before, after } },
        { plan: { text: { base: "1", records: { description: "A lever switches the adjacent lamp. " + after }, styles: {} } },
          current: { id: "1", messageIds: [channel], type: RevisionType.Manual, parentRevision: null, timestamp: now,
              records: { description: "A lever switches the adjacent lamp. " + before }, styles: {}, references: [] },
          options: { images: [], attachments: [] } }
    ), "example", me, now + 600_000);
    config.setConfig(C.FEEDBACK, []);
    config.setConfig(C.IS_LOCKED, true);
    config.setConfig(C.LOCK_REASON, "An editor is checking the published files.");
    config.setConfig(C.STATUS, SubmissionStatus.ACCEPTED);
    data["Republishing locked"] = await panel();
    config.setConfig(C.IS_LOCKED, false);
    config.setConfig(C.STATUS, SubmissionStatus.NEED_ENDORSEMENT);
    config.setConfig(C.ENDORSERS, []);
    config.setConfig(C.CREA_RECORD, { id: "AAAAAAAAAAAAAAAAAAAAAA", people: 1, conversations: 0, timelines: 1, lastActivity: now });
    data["Crea · Manual session"] = await panel();
    config.setConfig(C.CREA_RECORD, { id: "AAAAAAAAAAAAAAAAAAAAAA", people: 2, conversations: 1, timelines: 2, lastActivity: now });
    data["Crea · Assistant findings"] = await (await StarterEmbed.create(submission, undefined, {
        at: now, tried: "Switched the lever on and off.", observed: "The lamp lit at tick 4 and went dark at tick 19.",
        outcome: "pass", tester: "Alex", revision: "1", conversation: "example",
        files: [{ id: "100000000000000111", hash: "a".repeat(64), name: "indicator.litematic", changed: false }],
    })).payload(art);
    data["Choosing a channel"] = choosingChannel;
    data["Choosing attachments"] = choosingAttachments;
    data["Preparing the draft"] = preparingDraft;
    data["Empty review queue"] = await page(queuePage([], { filter: "all", number: 1 }, now, () => false), art);
    config.setConfig(C.FEEDBACK, [{
        id: "lever", kind: "question", text: "Can the lever go on the other side?",
        authorId: me, messageId: "100000000000000116", addressedTo: "author", source: "person", state: "resolved", at: now,
    }]);
    data["Feedback resolved"] = await page(feedbackPage(submission), art);
    return data;
}
