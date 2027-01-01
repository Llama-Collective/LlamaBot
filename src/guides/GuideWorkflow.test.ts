import "../testing/nativeStubs.js";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { ComponentType, MessageFlags, type AutocompleteInteraction, type ButtonInteraction, type ChatInputCommandInteraction, type ModalBuilder, type ModalSubmitInteraction } from "discord.js";
import type { ArchiveEntryData } from "../archive/ArchiveEntry.js";
import { splitCustomId } from "../components/CustomIds.js";
import { ConfigManager } from "../config/ConfigManager.js";
import { GuildConfigs } from "../config/GuildConfigs.js";
import { SubmissionStatus } from "../submissions/SubmissionStatus.js";
import { fakeGuild } from "../testing/FakeGuild.js";
import { modalFields } from "../testing/ModalFields.js";
import { checkComponents, checkModal } from "../ui/DiscordLimits.js";
import { checkedInteraction } from "../interaction/CheckedInteraction.js";
import { WorkQueue } from "../utils/WorkQueue.js";
import { GuideBotState } from "./GuideState.js";
import { DEFAULT_CHARTER, GUIDE_STRENGTHS, type GuideItem } from "./GuideTypes.js";

const { ArchiveEntry } = await import("../archive/ArchiveEntry.js");
const { SubmissionConfigs } = await import("../submissions/SubmissionConfigs.js");
const { checkedObservations, guideRecord } = await import("./GuideEvidence.js");
const { changeGuides, readGuides } = await import("./GuideStore.js");
const { guideAgentIfDue, runGuideAgent } = await import("./GuideAgent.js");
const { GuideAcceptButton, GuideEditButton, GuideEditModal, GuideRejectButton, GuideRejectModal, guideReviewMessage, guideReviewPage, postGuideDigest } = await import("./GuideDigest.js");
const { GuideCommand } = await import("../commands/GuideCommand.js");
const { GuidePageButton, guidePage, GuideUpdateModal, GuideItemMenu, GuideFilterMenu } = await import("./GuideBrowser.js");
const { guideContext } = await import("../agent/PreReviewRules.js");

const finding = "The hopper jammed when its output chest was full.";
const advice = "Check the filter when the output chest is full.";
const now = Date.now();

async function fixture(t: TestContext) {
    const holder = fakeGuild(["testingGuides"]);
    const folder = await fs.mkdtemp(path.join(process.cwd(), "test-guides-"));
    t.after(() => fs.rm(folder, { recursive: true, force: true }));
    const id = "150000000000000001";
    const channel = { id: "150000000000000002", code: "IS", name: "Item sorters", description: "", category: "Storage", path: "IS", position: 1 };
    const entry = new ArchiveEntry({
        id, name: "Sorter", code: "IS001", post: { threadId: "post" }, updatedAt: 42,
    } as ArchiveEntryData, path.join(folder, "archive", "IS", "IS001"));
    const config = new ConfigManager(path.join(folder, "submission.json"));
    config.setConfig(SubmissionConfigs.POST, entry.getData().post!);
    config.setConfig(SubmissionConfigs.STATUS, SubmissionStatus.ACCEPTED);
    config.setConfig(SubmissionConfigs.ARCHIVE_CHANNEL_ID, channel.id);
    config.setConfig(SubmissionConfigs.FEEDBACK, [{
        id: "reader", text: finding, authorId: "person", messageId: "post", at: 42, kind: "feedback",
        report: true, source: "person", addressedTo: "author", state: "open",
    }]);
    const revision = { id: "150000000000000004", summary: "first draft" };
    const submission = {
        getId: () => id, getConfigManager: () => config, getGuildHolder: () => holder,
        getRevisionsManager: () => ({
            getCurrentRevision: () => revision, getRevisionById: async () => revision,
        }),
    };
    const commits: string[] = [];
    const lock = new WorkQueue();
    const repo = {
        withRepoLock: lock.run.bind(lock), getChannelReferences: async () => [channel],
        iterateAllEntries: async (work: (...args: unknown[]) => Promise<void>) => work(entry, {}, channel),
        findEntryBySubmissionId: async () => ({ entry, channelRef: channel }),
        commitAndPush: async (message: string, paths: string[]) => {
            assert.ok(paths.every(file => file.startsWith(path.join(folder, "archive", "guides"))));
            commits.push(message);
            return true;
        },
    };
    const messages: string[] = [], edits: string[] = [], stages: string[] = [];
    const controls = { model: true, deliveryFailure: false, charterPasses: true, appliesTo: "category", duringCall: () => {} };
    const members = {
        cache: new Map([["maintainer", { displayName: "River" }]]),
        fetch: async () => { throw new Error("Member unavailable"); },
    };
    const staff = {
        id: "staff", isSendable: () => true,
        send: async (options: unknown) => {
            if (controls.deliveryFailure) throw new Error("offline");
            messages.push(JSON.stringify(options));
            return { id: String(messages.length) };
        },
        messages: { edit: async (_id: string, options: unknown) => { edits.push(JSON.stringify(options)); } },
    };
    const model = {
        specificationVersion: "v4", provider: "test", modelId: "guide-test", supportedUrls: {},
        doGenerate: async (options: { prompt: unknown; responseFormat: { schema: { properties: Record<string,unknown> } } }) => {
            const prompt = JSON.stringify(options.prompt);
            const stage = Object.keys(options.responseFormat.schema.properties)[0];
            stages.push(stage);
            controls.duringCall();
            const answer = stage === "observations" ? { observations: [
                { source: 0, quote: finding }, { source: 0, quote: "Invented a new issue" },
            ] } : stage === "supported" ? { supported: controls.charterPasses ? [0] : [] }
                : { proposals: [{
                    kind: "check", text: advice, rationale: "A full chest jammed a hopper.", strength: "should", appliesTo: controls.appliesTo,
                    evidence: [prompt.match(/o-[a-f0-9]{24}/)?.[0] ?? "bad"], conflictWith: null, newEvidence: "",
                }] };
            return {
                content: [{ type: "text", text: JSON.stringify(answer) }], warnings: [], finishReason: { unified: "stop", raw: "stop" },
                usage: { inputTokens: { total: 50, noCache: 50, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 30, text: 30, reasoning: 0 } },
            };
        },
    };
    const state = new ConfigManager(path.join(folder, "bot_state.json"));
    Object.assign(holder, {
        getGuildFolder: () => folder, getRepositoryManager: () => repo, getBotState: () => state,
        getBot: () => ({ models: { client: () => controls.model ? { model: () => model } : null } }),
        getGuild: () => ({ channels: { fetch: async () => staff }, members }),
        getSubmissionsManager: () => ({ getSubmission: async () => submission, cachedSubmission: () => submission }),
    });
    holder.getConfigManager().setConfig(GuildConfigs.GUIDE_DIGEST_CHANNEL_ID, staff.id);
    const replies: string[] = [];
    const click = (admin = true) => ({
        user: { id: "maintainer" }, member: { roles: { cache: new Map() } }, inCachedGuild: () => true, inGuild: () => true,
        memberPermissions: { has: () => admin }, deferReply: async () => {}, editReply: async (options: unknown) => replies.push(JSON.stringify(options)),
        reply: async (options: unknown) => replies.push(JSON.stringify(options)),
    } as unknown as ButtonInteraction);
    return { holder, folder, config, id, channel, entry, commits, controls, stages, messages, edits, state, click, replies };
}

test("mining, charter check, delivery and concurrent approvals produce one accepted, versioned item", async t => {
    const f = await fixture(t);
    const { holder, messages, commits, stages, edits } = f;
    const first = runGuideAgent(holder, now);
    assert.equal(runGuideAgent(holder, now), first);
    assert.deepEqual(await first, { observations: 1, proposals: 1, incomplete: false });
    assert.equal(stages.length, 3);
    assert.equal(messages.length, 1);
    assert.equal(JSON.parse(messages[0]).embeds[0].title, "Testing Guide Suggestion");
    assert.match(JSON.parse(messages[0]).embeds[0].description, /Applies to \*\*Item sorters \(IS\) only\*\*\nCheck · \*\*Should\*\*/);
    assert.match(messages[0], /reader feedback/);
    assert.doesNotMatch(messages[0], /Invented/);
    const pending = await readGuides(holder);
    const proposal = pending.items[0];
    assert.equal(proposal.status, "proposed");
    const deadline = Math.floor(proposal.expiresAt! / 1000);
    assert.ok(JSON.parse(messages[0]).embeds[0].description.includes(`Expires <t:${deadline}:R> · <t:${deadline}:f>`));
    assert.doesNotMatch(messages[0], /after four weeks/);
    assert.doesNotMatch(JSON.stringify(guideReviewMessage(pending, proposal, "Expired")), /<t:/);
    assert.doesNotMatch(JSON.stringify(guideReviewMessage(pending, { ...proposal, expiresAt: undefined })), /Expires|<t:/);
    assert.deepEqual(guideContext(pending.items, "IS", []), []);
    assert.equal(commits.length, 0);
    await guideAgentIfDue(holder, now + 100);
    assert.equal(messages.length, 1);
    assert.equal(stages.length, 3);
    const button = new GuideAcceptButton();
    await button.execute(holder, f.click(false), proposal.id);
    assert.equal(commits.length, 0);
    await Promise.all([button.execute(holder, f.click(), proposal.id), button.execute(holder, f.click(), proposal.id)]);
    assert.equal(commits.length, 1);
    assert.equal(edits.length, 1);
    assert.equal(JSON.parse(edits[0]).embeds[0].footer.text, "Accepted by River");
    assert.doesNotMatch(edits[0], /Expires|<t:/);
    assert.match(edits[0], /"components":\[\]/);
    assert.ok(f.replies.some(text => text.includes("no longer available")));
    const accepted = await readGuides(holder);
    assert.equal(accepted.items[0].status, "accepted");
    assert.equal(accepted.items[0].history.at(-1)?.by, "maintainer");
    assert.equal(guideContext(accepted.items, "IS", [])[0].id, proposal.id);
    assert.match(await fs.readFile(path.join(f.folder, "archive", "guides", "IS.md"), "utf8"), /Check the filter/);
    await runGuideAgent(holder, now + 200);
    assert.equal(stages.filter(item => item === "observations").length, 1);
    assert.equal((await readGuides(holder)).observations.length, 1);
});

test("older open suggestions get the clearer title once, in place, without another digest", async t => {
    const f = await fixture(t);
    await runGuideAgent(f.holder, now);
    const state = f.state.getConfig(GuideBotState.GUIDES)!;
    const [id] = Object.keys(state.digest);
    const { channelId, messageId } = state.digest[id];
    state.digest[id] = { channelId, messageId };
    f.state.setConfig(GuideBotState.GUIDES, state);
    await postGuideDigest(f.holder, now, true);
    assert.equal(f.edits.length, 0);
    await guideAgentIfDue(f.holder, now + 1);
    await guideAgentIfDue(f.holder, now + 2);
    assert.equal(f.messages.length, 1);
    assert.equal(f.edits.length, 1);
    assert.equal(JSON.parse(f.edits[0]).embeds[0].title, "Testing Guide Suggestion");
    assert.match(f.edits[0], /gd-e/);
    assert.equal(f.state.getConfig(GuideBotState.GUIDES)?.digest[id].messageId, messageId);
    assert.equal(f.commits.length, 0);
});

test("only the unmodified original charter adopts the new whole-server wording", async t => {
    const f = await fixture(t);
    const pathToCharter = path.join(f.folder, "archive", "guides", "charter.md");
    await fs.mkdir(path.dirname(pathToCharter), { recursive: true });
    const legacy = DEFAULT_CHARTER.replace("help people test submissions across this server or in a specific category",
        "help someone test a submission of this category");
    assert.notEqual(legacy, DEFAULT_CHARTER);
    await fs.writeFile(pathToCharter, legacy + "\n");
    assert.equal((await readGuides(f.holder)).charter, DEFAULT_CHARTER);
    const custom = legacy + "\nAsk for a time measurement.";
    await fs.writeFile(pathToCharter, custom);
    await changeGuides(f.holder, "save other changes", () => true);
    assert.equal((await readGuides(f.holder)).charter, custom);
    assert.equal(await fs.readFile(pathToCharter, "utf8"), custom);
    assert.equal(f.commits.length, 0);
});

test("an agent can propose transferable guidance without losing the category of the evidence", async t => {
    const f = await fixture(t);
    f.controls.appliesTo = "server";
    await runGuideAgent(f.holder, now);
    const files = await readGuides(f.holder);
    const item = files.items[0];
    assert.deepEqual(item.scope, { guild: true });
    assert.equal(files.observations[0].category, "IS");
    assert.match(f.messages[0], /Accept for whole server/);
    assert.match(f.messages[0], /Applies to \*\*Whole server\*\*/);
    assert.doesNotMatch(f.messages[0], /undefined/);
    const edit = new GuideEditButton();
    let form: ModalBuilder | undefined;
    await edit.execute(f.holder, Object.assign(f.click(), { showModal: async (m: ModalBuilder) => { form = m; } }), item.id);
    assert.ok(form);
    checkModal(form);
    const scope = form.toJSON().components[2];
    assert.ok(scope.type === ComponentType.Label && scope.component.type === ComponentType.StringSelect);
    assert.deepEqual(scope.component.options.map(option => option.value), ["*", "IS"]);
    assert.deepEqual(scope.component.options.filter(option => option.default).map(option => option.value), ["*"]);
    const submit = (value: string) => new GuideEditModal().execute(f.holder, {
        ...f.click(), fields: modalFields({ text: advice, strength: ["should"], scope: [value], kind: ["procedure"] }),
    } as unknown as ModalSubmitInteraction, item.id);
    await submit("unknown");
    assert.equal(f.commits.length, 0);
    await submit("IS");
    const saved = (await readGuides(f.holder)).items[0];
    assert.equal(saved.kind, "procedure");
    assert.deepEqual(saved.scope, { category: "IS" });
    assert.equal(saved.status, "accepted");
    assert.deepEqual(saved.evidence, item.evidence);
    assert.match(f.edits[0], /Item sorters \(IS\) only/);
    assert.equal(guideContext([saved], "TG", []).length, 0);
});

test("changing an accepted scope keeps its ID, evidence and approval, updates its receipt once and refuses a stale form", async t => {
    const f = await fixture(t);
    await runGuideAgent(f.holder, now);
    const [item] = (await readGuides(f.holder)).items;
    await new GuideAcceptButton().execute(f.holder, f.click(), item.id);
    const [original] = (await readGuides(f.holder)).items;
    const page = { page: 1 };
    const publicView = await guidePage(f.holder, page);
    assert.doesNotMatch(JSON.stringify(publicView), /gd-item|gd-update|g-[a-f0-9]/);
    const maintainer = await guidePage(f.holder, page, f.click());
    checkComponents(maintainer.components, "legacy");
    assert.match(JSON.stringify(maintainer), /Edit an accepted item/);
    const open = async (admin: boolean) => {
        let form: ModalBuilder | undefined;
        const press = Object.assign(f.click(admin), { values: [item.id], showModal: async (m: ModalBuilder) => { form = m; } });
        await new GuideItemMenu().execute(f.holder, press as never, page);
        return form;
    };
    assert.equal(await open(false), undefined);
    const form = await open(true);
    assert.ok(form);
    checkModal(form);
    const edit = new GuideUpdateModal();
    const parsed = edit.customId.read(splitCustomId(form.toJSON().custom_id).args);
    assert.ok(parsed);
    const submit = (scope: string, admin = true) => edit.execute(f.holder, {
        ...f.click(admin), fields: modalFields({ text: advice, strength: ["should"], scope: [scope], kind: ["check"] }),
        message: { flags: { has: (flag: number) => flag === MessageFlags.Ephemeral } },
        isFromMessage: () => true, deferUpdate: async () => {},
    } as unknown as ModalSubmitInteraction, parsed);
    await submit("*", false);
    await submit("missing");
    await submit("IS");
    assert.equal(f.commits.length, 1);
    await submit("*");
    assert.match(f.replies.at(-1)!, /Saved.*Whole server/);
    await submit("IS");
    assert.match(f.replies.at(-1)!, /changed or was retired/);
    const [saved] = (await readGuides(f.holder)).items;
    assert.deepEqual(saved.scope, { guild: true });
    assert.equal(saved.id, original.id);
    assert.deepEqual(saved.evidence, original.evidence);
    assert.deepEqual(saved.history.slice(0, -1), original.history);
    assert.equal(guideContext([saved], "TG", [])[0].id, item.id);
    assert.equal(f.commits.length, 2);
    await postGuideDigest(f.holder);
    assert.equal(f.messages.length, 1);
    assert.equal(f.edits.length, 2);
    assert.match(f.edits[1], /Applies to \*\*Whole server\*\*/);
    assert.match(f.edits[1], /Accepted by River/);
    assert.equal(f.state.getConfig(GuideBotState.GUIDES)?.digest[item.id].messageId, "1");
});

test("editing a proposal preselects its strength and accepts the new choice with its original evidence", async t => {
    const f = await fixture(t);
    await runGuideAgent(f.holder, now);
    const [item] = (await readGuides(f.holder)).items;
    const shown: ModalBuilder[] = [];
    const button = Object.assign(f.click(), { showModal: async (modal: ModalBuilder) => { shown.push(modal); } });
    await new GuideEditButton().execute(f.holder, button, item.id);
    assert.equal(shown.length, 1);
    const edit = new GuideEditModal();
    for (const strength of GUIDE_STRENGTHS) {
        const modal = strength === item.strength ? shown[0] : edit.getBuilder({ ...item, strength });
        checkModal(modal);
        const form = modal.toJSON();
        assert.equal(form.custom_id, edit.customId.write(item.id));
        const [text, choice] = form.components;
        assert.ok(text.type === ComponentType.Label && text.component.type === ComponentType.TextInput);
        assert.equal(text.component.value, advice);
        assert.ok(choice.type === ComponentType.Label && choice.component.type === ComponentType.StringSelect);
        const menu = choice.component;
        assert.equal(menu.custom_id, "strength");
        assert.equal(menu.required, true);
        assert.equal(menu.min_values, 1);
        assert.equal(menu.max_values, 1);
        assert.deepEqual(menu.options.map(option => option.value), ["must", "should", "consider"]);
        assert.deepEqual(menu.options.filter(option => option.default).map(option => option.value), [strength]);
    }
    const text = "Fill the output chest, then check whether the hopper jams.";
    const submit = (strength: string[] | string, admin = true) => edit.execute(f.holder, {
        ...f.click(admin), fields: modalFields({ text, strength }),
    } as unknown as ModalSubmitInteraction, item.id);
    await submit(["must"], false);
    for (const invalid of [[], ["always"], ["must", "should"]]) await submit(invalid);
    assert.equal(f.commits.length, 0);
    assert.equal(f.edits.length, 0);
    await submit(["must"]);
    await submit(["consider"]); // A second maintainer still had the old form open.
    const [accepted] = (await readGuides(f.holder)).items;
    assert.equal(f.commits.length, 1);
    assert.equal(accepted.status, "accepted");
    assert.equal(accepted.strength, "must");
    assert.equal(accepted.text, text);
    assert.equal(accepted.expiresAt, undefined);
    assert.deepEqual(accepted.evidence, item.evidence);
    assert.deepEqual(accepted.history.map(entry => entry.action), ["proposed", "edited", "accepted"]);
    assert.equal(f.edits.length, 1);
    assert.match(f.edits[0], /"components":\[\]/);
    assert.match(guideContext([accepted], "IS", [])[0].line, /check, must/);
    assert.ok((await fs.readFile(path.join(f.folder, "archive", "guides", "IS.md"), "utf8")).includes(`**must**: ${text}`));
});

test("one click rejects the suggestion without a reason and stale clicks cannot change the decision", async t => {
    const f = await fixture(t);
    await runGuideAgent(f.holder, now);
    const [item] = (await readGuides(f.holder)).items;
    const reject = new GuideRejectButton();
    await reject.execute(f.holder, f.click(false), item.id);
    assert.equal(f.commits.length, 0);
    await reject.execute(f.holder, f.click(), item.id);
    await new GuideAcceptButton().execute(f.holder, f.click(), item.id);
    const [saved] = (await readGuides(f.holder)).items;
    assert.equal(f.commits.length, 0);
    assert.equal(saved.status, "rejected");
    await assert.rejects(fs.access(path.join(f.folder, "archive", "guides")), { code: "ENOENT" });
    assert.equal((await fs.stat(path.join(f.folder, "guide-review.json"))).mode & 0o777, 0o600);
    assert.equal(saved.expiresAt, undefined);
    assert.equal(saved.reason, undefined);
    assert.equal(saved.history.at(-1)?.action, "rejected");
    assert.equal(saved.history.at(-1)?.by, "maintainer");
    assert.equal(saved.history.at(-1)?.note, undefined);
    assert.equal(f.edits.length, 1);
    assert.equal(JSON.parse(f.edits[0]).embeds[0].footer.text, "Rejected by River");
    assert.deepEqual(JSON.parse(f.edits[0]).components, []);
    assert.deepEqual(guideContext([saved], "IS", []), []);
});

test("a missing reviewer never exposes a numeric user ID or prevents a guide decision", async t => {
    const f = await fixture(t);
    await runGuideAgent(f.holder, now);
    const [item] = (await readGuides(f.holder)).items;
    const id = "150000000000000009";
    const reviewer = Object.assign(f.click(), { user: { id } });
    await new GuideAcceptButton().execute(f.holder, reviewer, item.id);
    assert.equal(JSON.parse(f.edits[0]).embeds[0].footer.text, "Accepted by a guide maintainer");
    assert.ok(!f.edits[0].includes(id));
    assert.equal((await readGuides(f.holder)).items[0].history.at(-1)?.by, id);
});

test("dismissing a conflict leaves the accepted guide intact and older open forms still preserve notes", async t => {
    const f = await fixture(t);
    await runGuideAgent(f.holder, now);
    const [item] = (await readGuides(f.holder)).items;
    const current = { ...item, id: "current", status: "accepted" as const };
    const conflict = { ...item, id: "conflict", conflictWith: current.id };
    const files = await changeGuides(f.holder, "seed", files => { files.items.push(current, conflict); return true; });
    const control = guideReviewMessage(files, conflict).components[0].components[0];
    assert.ok("label" in control.data && control.data.label === "Dismiss conflict");
    await new GuideRejectButton().execute(f.holder, f.click(), conflict.id);
    await new GuideRejectModal().execute(f.holder, {
        ...f.click(), fields: modalFields({ reason: "Only applies to this design." }),
    } as unknown as ModalSubmitInteraction, item.id);
    const [rejected, accepted, dismissed] = (await readGuides(f.holder)).items;
    assert.equal(rejected.history.at(-1)?.note, "Only applies to this design.");
    assert.deepEqual(accepted, current);
    assert.equal(dismissed.status, "rejected");
    assert.equal(dismissed.reason, undefined);
});

test("a guide form opened with a text strength still accepts a valid choice", async t => {
    const f = await fixture(t);
    await runGuideAgent(f.holder, now);
    const [item] = (await readGuides(f.holder)).items;
    await new GuideEditModal().execute(f.holder, {
        ...f.click(), fields: modalFields({ text: advice, strength: "Consider" }),
    } as unknown as ModalSubmitInteraction, item.id);
    assert.equal((await readGuides(f.holder)).items[0].strength, "consider");
});

test("an unavailable model leaves evidence eligible for a retry and a failed charter check never publishes an item", async t => {
    const f = await fixture(t);
    f.controls.model = false;
    assert.equal((await runGuideAgent(f.holder, now)).incomplete, true);
    assert.equal(f.state.getConfig(GuideBotState.GUIDES)?.mined[f.id], undefined);
    assert.equal(f.commits.length, 0);
    f.controls.model = true;
    f.controls.charterPasses = false;
    await guideAgentIfDue(f.holder, now + 1);
    const files = await readGuides(f.holder);
    assert.equal(files.observations.length, 1);
    assert.equal(files.items.length, 0);
    assert.equal(f.messages.length, 0);
});

test("a delivery failure retries the same saved proposal without drafting more or sending twice", async t => {
    const f = await fixture(t);
    f.controls.deliveryFailure = true;
    await assert.rejects(runGuideAgent(f.holder, now), /offline/);
    assert.equal(f.commits.length, 0);
    f.controls.deliveryFailure = false;
    await Promise.all([guideAgentIfDue(f.holder, now + 100), postGuideDigest(f.holder)]);
    assert.equal(f.messages.length, 1);
    assert.equal(f.stages.length, 3);
});

test("a stale or foreign record, a fabricated quotation and an expired button cannot change a guide", async t => {
    const f = await fixture(t);
    const submission = (await f.holder.getSubmissionsManager().getSubmission(f.id))!;
    const rec = (await guideRecord(f.holder, submission, f.entry, f.channel))!;
    assert.equal(await guideRecord(fakeGuild(["testingGuides"]), submission, f.entry, f.channel), null);
    assert.deepEqual(checkedObservations(rec, { observations: [
        { source: 0, quote: "It passed every variation." }, { source: 23, quote: finding },
    ] }, now), []);
    f.controls.duringCall = () => f.config.setConfig(SubmissionConfigs.STATUS, SubmissionStatus.RETRACTED);
    assert.equal((await runGuideAgent(f.holder, now)).observations, 0);
    assert.equal(f.commits.length, 0);
    const expired: GuideItem = {
        id: "old", kind: "check", scope: { category: "IS" }, strength: "should", text: advice, rationale: "Full output",
        status: "proposed", history: [], expiresAt: now - 100, evidence: [],
    };
    const conflict = { ...expired, id: "flag", conflictWith: "known", expiresAt: now + 10_000 };
    await changeGuides(f.holder, "seed", files => { files.items.push(expired, conflict); return true; });
    const button = new GuideAcceptButton();
    await button.execute(f.holder, f.click(), expired.id);
    await button.execute(f.holder, f.click(), conflict.id);
    const files = await readGuides(f.holder);
    assert.equal(guideReviewMessage(files, conflict).components[0].components.length, 1);
    assert.ok(files.items.every(item => item.status === "proposed"));
    assert.equal(f.commits.length, 0);
    f.holder.getConfigManager().setConfig(GuildConfigs.BOT_FEATURES, []);
    await button.execute(f.holder, f.click(), conflict.id);
    assert.match(f.replies.at(-1)!, /turned off/);
    await runGuideAgent(f.holder);
    assert.equal(f.commits.length, 0);
});

test("a maintainer can review privately without a digest channel and cannot invent a category", async t => {
    const f = await fixture(t);
    f.holder.getConfigManager().setConfig(GuildConfigs.GUIDE_DIGEST_CHANNEL_ID, "");
    const command = new GuideCommand();
    assert.ok(command.getBuilder(f.holder).toJSON().options);
    await runGuideAgent(f.holder);
    const action = (sub: string, category: string) => ({
        ...f.click(), options: { getSubcommand: () => sub, getString: () => category, getInteger: () => 1 },
    } as unknown as ChatInputCommandInteraction);
    await command.execute(f.holder, action("review", "IS"));
    assert.equal(f.messages.length, 0);
    assert.match(f.replies.at(-1)!, /gd-a/);
    await command.execute(f.holder, action("add", "other"));
    assert.match(f.replies.at(-1)!, /archive channel code/);
    assert.equal(f.commits.length, 0);
});

test("/guide show browses all accepted items, preserves category filters and keeps unapproved records private", async t => {
    const f = await fixture(t);
    const repo = f.holder.getRepositoryManager();
    Object.assign(repo, { getChannelReferences: async () => [f.channel, { ...f.channel, code: "TG", name: "Test sets" }] });
    const command = new GuideCommand();
    const show = command.getBuilder(f.holder).toJSON().options?.find(option => option.name === "show");
    assert.ok(show && "options" in show);
    const category = show.options?.find(option => option.name === "category");
    assert.ok(category && !category.required);
    const run = (code: string | null = null, page = 1) => command.execute(f.holder, checkedInteraction({
        ...f.click(false), options: { getSubcommand: () => "show", getString: () => code, getInteger: () => page },
    } as unknown as ChatInputCommandInteraction));
    const latest = () => f.replies.at(-1)!;
    const click = async (label: string) => {
        const row = JSON.parse(latest()).components[0].components as { label: string; custom_id: string }[];
        const { id, args } = splitCustomId(row.find(control => control.label === label)!.custom_id);
        const handler = new GuidePageButton();
        assert.equal(id, handler.getID());
        const input = handler.customId.read(args);
        assert.ok(input);
        await handler.execute(f.holder, checkedInteraction(Object.assign(f.click(false), { deferUpdate: async () => {} })), input);
    };
    await run();
    assert.match(latest(), /No accepted guide items/);
    const sample: GuideItem = {
        id: "g-test", status: "accepted", kind: "check", strength: "must", scope: { category: "IS" },
        text: "x".repeat(500), evidence: [], history: [], rationale: "unpublished explanation",
    };
    await changeGuides(f.holder, "seed", files => {
        files.items.push({ ...sample, id: "g-other", scope: { category: "TG" }, text: "Compare the sorting results." });
        for (let i = 1; i <= 7; i++) files.items.push({ ...sample, id: `g-check-${i}`, text: i === 7 ? "Check the seventh sorter." : sample.text });
        for (const status of ["candidate", "proposed", "rejected", "retired"] as const) {
            files.items.push({ ...sample, id: status, status, text: "Private proposal." });
        }
        return true;
    });
    await run();
    assert.match(latest(), /8 accepted items · Page 1 of 2/);
    assert.match(latest(), /Item sorters \(IS\)/);
    assert.doesNotMatch(latest(), /g-other|Private proposal|unpublished explanation/);
    assert.equal(latest().split(sample.text).length - 1, 6);
    await click("Next");
    assert.match(latest(), /Page 2 of 2/);
    assert.match(latest(), /Check the seventh sorter/);
    assert.match(latest(), /Test sets \(TG\)/);
    assert.match(latest(), /Compare the sorting results/);
    assert.doesNotMatch(latest(), /Private proposal/);
    await click("Previous");
    assert.match(latest(), /Page 1 of 2/);
    await run("is");
    await click("Next");
    assert.match(latest(), /7 accepted items · Page 2 of 2/);
    assert.doesNotMatch(latest(), /Compare the sorting results/);
    await click("All categories");
    assert.match(latest(), /8 accepted items · Page 1 of 2/);
    await run("missing");
    assert.match(latest(), /archive channel code/);
    await run("TG");
    assert.match(latest(), /Compare the sorting results/);
    assert.doesNotMatch(latest(), /g-check-/);
    f.holder.getConfigManager().setConfig(GuildConfigs.BOT_FEATURES, []);
    await click("All categories");
    assert.match(latest(), /turned off/);
    assert.equal(f.commits.length, 1);
});

test("legacy test fixtures provide exact published evidence even without feedback and revision summaries", async t => {
    const f = await fixture(t);
    const submission = (await f.holder.getSubmissionsManager().getSubmission(f.id))!;
    f.config.setConfig(SubmissionConfigs.FEEDBACK, []);
    f.entry.getData().code = "TG001";
    const text = "Use a full chest of mixed shulker boxes as input.";
    f.entry.getData().records = { "test-sets": [text] };
    const record = (await guideRecord(f.holder, submission, f.entry, f.channel))!;
    const [obs] = checkedObservations(record, { observations: [{ source: 0, quote: text }] }, now);
    assert.deepEqual(obs.cites, [{ postCode: "TG001", section: "test-sets" }]);
    assert.equal(obs.text, text);
});

test("manual items default to the whole server and searchable scopes work beyond the first 25 categories", async t => {
    const f = await fixture(t);
    const channels = Array.from({ length: 41 }, (_, i) => ({ ...f.channel, code: "T" + i, name: "testing-area-" + i }));
    Object.assign(f.holder.getRepositoryManager(), { getChannelReferences: async () => channels });
    const command = new GuideCommand();
    const add = (text: string, category?: string) => {
        const fields: Record<string, string | undefined> = { category, kind: "check", strength: "must", text };
        return command.execute(f.holder, {
            ...f.click(), options: { getSubcommand: () => "add", getString: (key: string) => fields[key] ?? null },
        } as unknown as ChatInputCommandInteraction);
    };
    await add("Check all relevant directions.");
    await add("Check the last filter.", "t40");
    const { items } = await readGuides(f.holder);
    assert.deepEqual(items.map(item => item.scope), [{ guild: true }, { category: "T40" }]);
    const get = async (name: string, value: string, admin = true) => {
        let result: { name: string; value: string }[] = [];
        await command.autocomplete(f.holder, {
            ...f.click(admin), options: { getFocused: () => ({ name, value }), getSubcommand: () => "edit" },
            respond: async (rows: typeof result) => { result = rows; },
        } as unknown as AutocompleteInteraction);
        return result;
    };
    assert.equal((await get("category", "")).length, 25);
    assert.equal((await get("category", ""))[0].value, "*");
    assert.equal((await get("category", "area 40"))[0].value, "T40");
    assert.equal((await get("item", "last filter"))[0].value, items[1].id);
    assert.deepEqual(await get("item", "last filter", false), []);
    const render = async (category?: string) => JSON.stringify((await guidePage(f.holder, { page: 1, category })).embeds);
    assert.match(await render("T40"), /all relevant directions.*last filter/);
    assert.match(await render("T20"), /all relevant directions/);
    assert.doesNotMatch(await render("T20"), /last filter/);
    assert.doesNotMatch(await render("*"), /last filter/);
    const forms: ModalBuilder[] = [];
    await command.execute(f.holder, {
        ...f.click(), options: { getSubcommand: () => "edit", getString: (key: string) => key === "item" ? items[0].id : "T40" },
        showModal: async (form: ModalBuilder) => { forms.push(form); },
    } as unknown as ChatInputCommandInteraction);
    checkModal(forms[0]);
    const scope = forms[0].toJSON().components[2];
    assert.ok(scope.type === ComponentType.Label && scope.component.type === ComponentType.StringSelect);
    assert.deepEqual(scope.component.options.filter(option => option.default).map(option => option.value), ["T40"]);
    const filter = new GuideFilterMenu();
    const choices = channels.map(({ name, code }) => ({ label: name, value: code }));
    const pages = [1, 2].map(n => filter.getBuilder(choices, n, { page: 1 }).toJSON());
    assert.ok(pages.every(p => p.options.length <= 25));
    assert.deepEqual(pages.flatMap(p => p.options.map(o => o.value).filter(v => v.startsWith("T"))), channels.map(c => c.code));
});

test("private review pages show shared suggestions with the matching category and offer the remaining decisions", async t => {
    const f = await fixture(t);
    await runGuideAgent(f.holder, now);
    await changeGuides(f.holder, "seed", files => {
        const base = files.items[0];
        files.items.push({ ...base, id: "wide", scope: { guild: true }, text: "Check other directions." });
        files.items.push({ ...base, id: "different", scope: { category: "TG" }, text: "Check the fixture." });
        return true;
    });
    const first = await guideReviewPage(f.holder, { category: "is", page: 1 });
    assert.match(first.content, /1 of 2/);
    assert.match(JSON.stringify(first.components), /gd-review-page\|2\|IS/);
    checkComponents(first.components, "legacy");
    const second = await guideReviewPage(f.holder, { category: "IS", page: 2 });
    assert.match(second.content, /2 of 2/);
    assert.match(JSON.stringify(second.embeds), /Check other directions/);
    assert.doesNotMatch(JSON.stringify(second), /Check the fixture/);
    const shared = await guideReviewPage(f.holder, { category: "*", page: 1 });
    assert.match(shared.content, /1 of 1/);
    await new GuideAcceptButton().execute(f.holder, Object.assign(f.click(), {
        message: { flags: { has: () => true } }, isButton: () => true, deferUpdate: async () => {},
    }), "wide");
    assert.match(f.replies.at(-1)!, /Review remaining \(2\)/);
    assert.match((await guideReviewPage(f.holder, { category: "*", page: 1 })).content, /No suggestions/);
});
