import "../testing/nativeStubs.js";
import assert from "node:assert/strict";
import test from "node:test";
import { ButtonStyle, MessageFlags, PermissionFlagsBits } from "discord.js";
import sharp from "sharp";
import { designExamples } from "../testing/DesignExamples.js";
import { screenText } from "../testing/ScreenText.js";
import { button, canIllustrate, clip, page, privateScreen, replacePage, sectionPages } from "./Design.js";
import { illustrations, llamaIcon, type Pose } from "./Llama.js";
import { llamaPoses, nextPose, pinnedPose, type LlamaTheme } from "./LlamaChoice.js";
import { fileSummary, submissionFilesPage } from "../submissions/sections/SubmissionFiles.js";
import type { Submission } from "../submissions/Submission.js";
import type { Attachment } from "../submissions/Attachment.js";
import { SubmissionConfigs as C } from "../submissions/SubmissionConfigs.js";
import { getAttachmentPostMessage, getAttachmentSetMessage } from "../utils/attachments/AttachmentMessages.js";
import { displayAttachmentLink } from "../utils/attachments/AttachmentKinds.js";
import { outbound } from "./Outbound.js";

type Component = {
    type: number;
    content?: string;
    custom_id?: string;
    style?: ButtonStyle;
    url?: string;
    label?: string;
    components?: Component[];
    accessory?: Component;
};
type Sample = {
    components: Component[];
    flags?: number;
    content?: string;
    allowedMentions: { parse: string[] };
    embeds?: { title: string; description?: string; fields?: { name: string; value: string }[]; thumbnail?: { url: string }; footer?: unknown }[];
};
const flatten = (items: Component[]): Component[] =>
    items.flatMap((item) => [item, ...flatten(item.components ?? []), ...(item.accessory ? [item.accessory] : [])]);
const samples: Record<string, Sample> = JSON.parse(JSON.stringify(await designExamples()));
const controls = (sample: Sample) =>
    flatten(sample.components)
        .filter((item) => item.custom_id)
        .map((item) => item.custom_id);

test("every real gallery payload passes final preflight as a single Discord message", async () => {
    for (const [name, sample] of Object.entries(await designExamples())) {
        const parts = await outbound(sample as Parameters<typeof outbound>[0], "exact");
        assert.equal(parts.length, 1, name);
    }
});

test("linked feedback follows the file checklist, draft link and any review details", () => {
    const status = samples["Checklist with feedback"];
    const panel = status.embeds![0];
    assert.match(panel.description!, /indicator\.litematic[\s\S]*Current draft/);
    assert.doesNotMatch(panel.description!, /Open feedback|Can the lever/);
    const last = panel.fields?.at(-1);
    assert.equal(last?.name, "Open feedback");
    const text = last!.value;
    assert.match(text, /Authors.*Can the lever go on the other side.*\/100000000000000116>/);
    assert.match(text, /Reviewers.*Check the lamp.*\/100000000000000117>/);
    assert.match(text, /More → Review → Feedback$/);
    assert.doesNotMatch(text, /Where is the schematic|100000000000000118|1 open question/);
    assert.deepEqual(controls(status), ["p-files|open", "p-more"]);
    assert.match(samples["Submission draft"].embeds![0].thumbnail!.url, /preview\.png$/);
    assert.deepEqual(controls(samples["Suggested edit"]), ["staff-tool|confirm:example", "staff-tool|cancel:example"]);
});

test("selected uploads appear once and undecided uploads have their own question and picker", () => {
    const status = samples["Checklist with uploads"];
    const text = screenText(status);
    for (const once of ["preview.png", "indicator.litematic", "timeline.zip", "timeline.crea.zip"]) {
        assert.equal(text.split(once).length, 2, once);
    }
    assert.match(text, /timeline\.zip\?[^ ]+ \(timeline\.crea\.zip\)/);
    assert.match(text, /2×2×1.*26\.4\.1/);
    assert.match(text, /Light · 1 timeline · up to tick 3/);
    assert.doesNotMatch(text, /Pre-review|No editor assigned|posted in the thread|world\.zip|notes\.zip|timeline-v2|Pending|Sol/);
    assert.deepEqual(controls(status), ["p-files|open", "p-more"]);
    assert.equal(controls(samples["Upload question"]).length, 2);
    assert.match(screenText(samples["Choose files"]), /timeline-v2\.crea\.zip[\s\S]*world\.zip[\s\S]*notes\.zip/);
    assert.match(screenText(samples["Submission downloads"]), /2 × 2 × 1.*26\.4\.1/);
});

test("filenames on Discord downloads only get an alias when the saved name changed", () => {
    const url = "https://cdn.discordapp.com/attachments/11/22/one%20bit.zip?ex=01&is=02&hm=a";
    assert.equal(displayAttachmentLink(url, "one bit.zip"), url);
    assert.equal(displayAttachmentLink(url, "one bit.crea.zip"), url + " (one bit.crea.zip)");
    assert.equal(displayAttachmentLink(url.replace("%20", "%ZZ"), "one%ZZbit.zip"), url.replace("%20", "%ZZ"));
    const file = { name: "one bit.zip", contentType: "application/zip", timestamp: 1, url, canDownload: true } as Attachment;
    for (const render of [getAttachmentPostMessage, getAttachmentSetMessage]) {
        const result = render(file);
        assert.equal(result.split(url).length, 2);
        assert.ok(result.includes(" " + url + " "));
        assert.doesNotMatch(result, /one bit\.zip/);
        assert.ok(render({ ...file, name: "one bit.crea.zip" }).includes(url + " (one bit.crea.zip)"));
    }
});

test("Discord screens respect component, text, URL and row limits, without extra pings", () => {
    for (const [name, sample] of Object.entries(samples)) {
        assert.deepEqual(sample.allowedMentions.parse, [], name);
        const nodes = flatten(sample.components);
        if (sample.flags === MessageFlags.IsComponentsV2) {
            assert.equal(sample.content, undefined, name);
            assert.equal(sample.embeds, undefined, name);
            assert.ok(nodes.length <= 40, name);
            assert.ok(nodes.reduce((sum, c) => sum + (c.content?.length ?? 0), 0) <= 4000, name);
        } else {
            assert.ok(sample.components.length <= 5, name);
            for (const embed of sample.embeds ?? []) {
                assert.ok((embed.description?.length ?? 0) <= 4096, name);
                assert.ok(screenText(embed).length <= 6000, name);
            }
        }
        const ids = controls(sample);
        assert.equal(new Set(ids).size, ids.length, name);
        for (const node of nodes) {
            if (node.type === 1) assert.ok(node.components!.length <= 5 && node.components!.length > 0, name);
            if (node.type === 2 && node.style === ButtonStyle.Link) assert.ok(node.url && node.url.length <= 512, name);
            if (node.custom_id) assert.ok(node.custom_id.length <= 100, name);
            if (node.label) assert.ok(node.label.length <= 80, name);
        }
    }
});

test("personal settings and assignment previews fit the shared design", () => {
    assert.match(screenText(samples["Your settings"]), /2 open reviews[\s\S]*Limit 3/);
    assert.match(screenText(samples["Pause assignments"]), /Your current reviews stay with you/);
    assert.equal(controls(samples["Pause assignments"]).length, 2);
});

test("a single short prompt leads a live checklist, with completed choices, file links and a private More menu", () => {
    const initial = samples["New submission"],
        choosing = samples["Choosing tags"],
        review = samples["Submission in review"];
    assert.equal(initial.embeds![0].title, "Who designed this?");
    assert.equal(initial.embeds![0].footer, undefined);
    assert.match(screenText(initial), /→  \*\*Authors\*\*[\s\S]+○  Channel/);
    assert.match(screenText(choosing), /✓  Authors   ·   Sol[\s\S]+→  \*\*Tags\*\*/);
    assert.match(screenText(review), /Needs 1 more endorsement/);
    assert.match(screenText(review), /→  \*\*Endorsements\*\*   ·   1\/2/);
    assert.match(screenText(review), /\[preview.png\]\(https:/);
    assert.match(screenText(review), /\[indicator.litematic\]\(https:/);
    assert.match(screenText(review), /timeline.crea.zip[\s\S]+up to tick 3/);
    assert.match(screenText(review), /Current draft/);
    assert.match(screenText(samples["Uploaded session"]), /Original uploads[\s\S]*1 timeline/);
    assert.deepEqual(controls(review), ["p-files|open", "p-more"]);
    const all = controls(samples["Post tools"]);
    for (const id of [
        "p-edit-text",
        "set-authors-button|set",
        "set-archive-channel-button",
        "set-tags-button",
        "p-view",
        "p-since",
        "review-editor",
        "rename-button",
        "set-attachments-button",
        "set-images-button",
    ])
        assert.ok(all.includes(id), id);
    assert.ok(!all.includes("p-edit"));
    const content = samples["Post tools"].components[0].components!;
    const group = (label: string) => {
        const i = content.findIndex((item) => (item.content ?? item.components?.[0].content)?.startsWith("**" + label + "**"));
        assert.ok(i >= 0, label);
        return content[i + 1].components?.map((button) => button.label);
    };
    assert.deepEqual(group("Draft"), ["View post", "Edit text"]);
    assert.doesNotMatch(JSON.stringify(samples["Post tools"]), /Ask AI to edit|p-draft\|ai/);
    assert.deepEqual(group("Post details"), ["Rename", "Authors", "Channel", "Tags"]);
    assert.match(content.find((item) => item.accessory?.label === "Editor")?.components?.[0].content ?? "", /Review/);
    assert.ok(group("Files")?.includes("Alt text"));
    assert.ok(group("Review")?.includes("Since you looked"));
    assert.ok(!group("Review")?.includes("Test with Crea"));
    const optional = content.find((item) => item.accessory?.custom_id === "test-with-crea-button");
    assert.equal(optional!.components![0].content, "**Optional testing**\n-# 200 credits left");
    assert.equal(samples["Submission in review"].embeds![0].footer, undefined);
    assert.doesNotMatch(screenText(samples["Submission in review"]), /940|in this archive/);
    assert.match(screenText(samples["Test with Crea"]), /-# 200 credits left/);
    assert.match(screenText(samples["Test with Crea"]), /Testing is optional/);
    for (const sample of Object.values(samples).filter((s) => s.embeds?.some((e) => e.description?.includes("Authors")))) {
        assert.ok(sample.components.length <= 1);
        assert.ok(controls(sample).length <= 3);
    }
    assert.ok(controls(samples["Ready to publish"]).includes("publish-button"));
    assert.ok(!controls(samples["On hold"]).includes("publish-button"));
    assert.match(screenText(samples["Published"]), /Open post/);
});

test("More keeps the current tools in their groups and hides editing controls from visitors", () => {
    const all = samples["Post tools with suggestions"];
    const visitor = controls(samples["Read-only post tools"]);
    assert.ok(visitor.includes("p-view"));
    assert.ok(visitor.includes("p-since"));
    for (const id of [
        "rename-button",
        "p-edit-text",
        "set-images-button",
        "test-with-crea-button",
        "review-editor",
        "health-alt",
    ]) {
        assert.ok(!visitor.includes(id), id);
        assert.ok(controls(all).includes(id), id);
    }
    assert.ok(controls(all).includes("fb-list"));
    assert.ok(controls(all).includes("pr-show"));
    assert.ok(flatten(all.components).length <= 40);
    for (const name of ["Post tools", "Read-only post tools", "Post tools with suggestions", "Retracted post tools"]) {
        const nodes = flatten(samples[name].components);
        assert.ok(nodes.every((node) => !node.label?.includes("Ask AI") && node.custom_id !== "p-edit" && node.type !== 3));
    }
});

test("checklist suggestions are optional and immediately reviewable next to the manual choice", () => {
    const screen = samples["Suggested answers"];
    assert.match(screenText(screen), /Suggested authors and files\. Nothing applied yet/);
    assert.doesNotMatch(screenText(screen), /Waiting for|AI filled/);
    assert.equal(screen.embeds![0].title, "Who designed this?");
    assert.deepEqual(
        screen.components[0].components!.map((item) => item.label),
        ["Choose authors", "Review suggestions", "More"]
    );
});

test("a rejection freezes testing and a retraction leaves it available, with separate illustrations", () => {
    assert.match(samples["On hold"].embeds![0].thumbnail!.url, /^attachment:\/\/llamabot-(hold|pauseflag)\.png$/);
    assert.match(samples["Republishing locked"].embeds![0].thumbnail!.url, /^attachment:\/\/llamabot-(locked|padlock)\.png$/);
    const rejected = samples["Rejected submission"],
        retracted = samples["Retracted post"];
    assert.equal(rejected.embeds![0].thumbnail!.url, "attachment://llamabot-rejected.png");
    assert.equal(retracted.embeds![0].thumbnail!.url, "attachment://llamabot-retracted.png");
    assert.ok(!controls(rejected).includes("test-with-crea-button"));
    assert.doesNotMatch(screenText(rejected), /credits? left/);
    assert.doesNotMatch(screenText(retracted), /credits? left/);
    assert.ok(!controls(retracted).includes("test-with-crea-button"));
    assert.ok(controls(samples["Retracted post tools"]).includes("test-with-crea-button"));
    assert.ok(!controls(rejected).includes("publish-button"));
    assert.ok(controls(retracted).includes("p-more"));
});

test("each checklist step has its own art and support for multiple submissions", () => {
    const phases = {
        "New submission": "curious", "Choosing a channel": "channel", "Choosing tags": "tags",
        "Uploaded session": "images", "Choosing attachments": "attachments", "Preparing the draft": "draft",
        "Submission in review": "review", "Ready to publish": "ready", "Published": "done",
        "Checklist with feedback": "feedback",
    } as const;
    const shown = new Set<string>();
    for (const [name, theme] of Object.entries(phases)) {
        const url = samples[name].embeds![0].thumbnail!.url;
        assert.ok(llamaPoses[theme].some(pose => url === "attachment://llamabot-" + pose + ".png"), name + " " + url);
        shown.add(url);
        const seen = Array.from({ length: 24 }, (_, i) => pinnedPose(theme, String(150000000000000000n + BigInt(i))));
        assert.deepEqual(new Set(seen), new Set(llamaPoses[theme]));
    }
    assert.equal(shown.size, Object.keys(phases).length);
});

test("each person gets a full cycle of distinct poses, independent of other people and redraws", () => {
    const assigned = Object.values(llamaPoses).flat();
    assert.deepEqual([...assigned].sort(), Object.keys(illustrations).sort(), "one home for each portrait");
    for (const theme of Object.keys(llamaPoses) as LlamaTheme[]) {
        const options = llamaPoses[theme];
        if (theme !== "rejected" && theme !== "retracted") assert.ok(options.length > 1, theme);
        const viewer = "reviewer A";
        const results: Pose[] = [];
        for (let turn = 0; turn < options.length; turn++) {
            const visit = { user: { id: viewer } };
            const pose = nextPose(theme, visit);
            results.push(pose);
            nextPose(theme, { author: { id: "reviewer B" } });
            assert.equal(nextPose(theme, visit), pose, "same request keeps its thumbnail");
        }
        assert.deepEqual(new Set(results), new Set(options));
        assert.equal(nextPose(theme, { author: { id: viewer } }), results[0]);
    }
});

test("Crea and Post tools keep the same picture through a balance update and rotate on a new visit", async () => {
    for (const pose of ["testing","tools"] as const) {
        const view = { title: "Review", pose };
        const request = { user: { id: "balance-tester" } };
        const initial = await page(view, true, request);
        const again = await page(view, true, { user: request.user });
        const delayed = await page({ ...view, footer: "200 credits left" }, true, request);
        assert.notEqual(again.files[0].name, initial.files[0].name);
        assert.equal(delayed.files[0].name, initial.files[0].name);
        assert.equal(delayed.files[0].attachment, initial.files[0].attachment);
        assert.equal(delayed.files.length, 1);
        assert.ok(JSON.stringify(delayed.components).includes("attachment://" + delayed.files[0].name));
    }
});

test("all poses render to small transparent PNGs and the same pose is reused", async () => {
    const results = new Set<string>();
    for (const pose of Object.keys(illustrations) as Pose[]) {
        const bytes = await llamaIcon(pose);
        assert.equal(await llamaIcon(pose), bytes);
        assert.ok(bytes.length < 100_000);
        const data = await sharp(bytes).metadata();
        assert.equal(data.width, 192);
        assert.equal(data.height, 192);
        assert.equal(data.format, "png");
        assert.equal(data.hasAlpha, true);
        const a = await sharp(bytes).extractChannel("alpha").raw().toBuffer();
        for (let i = 0; i < 192; i++) {
            assert.ok(!a[i] && !a[191 * 192 + i] && !a[i * 192] && !a[i * 192 + 191], pose + " cropped");
        }
        results.add(bytes.toString("base64"));
    }
    assert.equal(results.size, Object.keys(illustrations).length);
});

test("without Attach Files the content and controls survive and upgrades clear legacy fields only once", async () => {
    assert.equal(canIllustrate({ has: (bit) => bit === PermissionFlagsBits.AttachFiles }), true);
    assert.equal(canIllustrate(null), false);
    const screen = await page(
        { title: "Pick a file", pose: "guide", sections: [{ text: "A", action: button("choose", "Choose") }] },
        false
    );
    assert.equal(screen.files.length, 0);
    assert.match(screenText(screen), /Choose/);
    assert.ok(privateScreen(screen).flags.includes(MessageFlags.Ephemeral));
    assert.deepEqual(replacePage(screen, { flags: { has: () => false } }), { ...screen, content: null, embeds: [] });
    assert.equal(replacePage(screen, { flags: { has: () => true } }), screen);
    assert.equal(clip("abc🦙def", 5), "abc…");
});

test("Discord sees the signed URL once, with the new filename only when it changed", async () => {
    const expired = "https://cdn.discordapp.com/attachments/100000000000000000/200000000000000000/old.png?ex=00000000";
    const files = Array.from({ length: 6 }, (_, i) => ({
        name: `file-${i}.png`,
        url: i ? `https://example.invalid/${i}` : expired,
    })) as Attachment[];
    let called = false;
    const post = async () => {
        called = true;
    };
    const sub = {
        getConfigManager: () => ({ getConfig: (key: unknown) => (key === C.ATTACHMENTS ? files : []) }),
        getGuildHolder: () => ({ getBot: () => ({ client: { rest: { post } } }) }),
    } as unknown as Submission;
    const first = await submissionFilesPage(sub);
    assert.equal(first.sections![0].action, undefined);
    assert.equal(called, false);
    assert.equal(first.sections![0].label, undefined);
    assert.equal(first.sections![0].text.split("\n")[0], expired + " (file-0.png)");
    assert.ok(fileSummary(files, 540, 2).startsWith(expired + " (file-0.png)"));
    assert.equal(fileSummary([{ ...files[0], name: "old.png" }], 540, 2), expired);
    assert.doesNotMatch(fileSummary(files, 540, 2), /\]\(https:\/\/cdn\.discordapp\.com/);
    const target = first.sections![1].action!.toJSON();
    assert.ok("url" in target && target.url === files[1].url);
    assert.equal(first.sections!.length, 4);
    assert.match(first.footer!, /1 of 2/);
    const last = await submissionFilesPage(sub, 999);
    assert.match(last.footer!, /2 of 2/);
    assert.match(last.sections!.at(-1)!.label!, /file-5/);
    assert.doesNotMatch(fileSummary([{ ...files[0], url: "javascript:void(0)" }], 500, 1), /javascript/);
    assert.match(fileSummary(files, 10, 1), /Open files/);
});

test("long raw attachment URLs paginate intact and never displace their filenames or metadata", async () => {
    const files = Array.from({ length: 10 }, (_, i) => ({
        name: `timeline-${i}.crea.zip`,
        description: "Details 🦙".repeat(40),
        url: `https://media.discordapp.net/attachments/12/${i}/photo(a).png?hm=${"x".repeat(1500)}`,
    })) as Attachment[];
    const sub = {
        getConfigManager: () => ({ getConfig: (key: unknown) => (key === C.ATTACHMENTS ? files : []) }),
    } as unknown as Submission;
    const lines: string[] = [];
    for (let i = 0; i < 10; i++) {
        const part = await submissionFilesPage(sub, i);
        const output = screenText(await page(part));
        assert.ok(output.length <= 4000);
        for (const section of part.sections!) {
            assert.equal(section.action, undefined);
            lines.push(
                ...section.text
                    .split("\n")
                    .filter((s) => s.startsWith("https://"))
                    .map((s) => s.split(" ")[0])
            );
            assert.ok(output.includes(lines.at(-1)!));
        }
        if (!part.controls?.[0].components.some((b) => "label" in b.data && b.data.label === "Next")) break;
    }
    assert.deepEqual(
        lines,
        files.map((file) => file.url)
    );
    assert.doesNotMatch(fileSummary(files, 500, 3), /https:/);
});

test("oversized interactive details put a single decision only on the final chunk", async () => {
    const detail = "A sentence with an emoji 🦙.\n".repeat(390);
    const sections = sectionPages([{ text: detail, action: button("accept", "Confirm") }], 4);
    assert.ok(sections.length > 2);
    assert.equal(
        sections
            .flat()
            .map((item) => item.text)
            .join(""),
        detail
    );
    assert.equal(sections.flat().filter((item) => item.action).length, 1);
    assert.ok(sections.at(-1)!.at(-1)!.action);
    for (const chunk of sections) {
        const message = await page({ title: "Review this change", sections: chunk });
        assert.ok(screenText(message).length <= 4000);
    }
});
