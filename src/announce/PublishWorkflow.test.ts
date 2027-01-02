import "../testing/nativeStubs.js";
import assert from "node:assert/strict";
import test from "node:test";
import { MessageFlags, type ButtonInteraction, type ModalSubmitInteraction } from "discord.js";
import { ConfigManager } from "../config/ConfigManager.js";
import { GuildConfigs } from "../config/GuildConfigs.js";
import { fakeGuild } from "../testing/FakeGuild.js";
import { WorkQueue } from "../utils/WorkQueue.js";
import { splitCustomId } from "../components/CustomIds.js";
import type { Submission } from "../submissions/Submission.js";

const { AnnouncementOpenButton } = await import("./AnnouncementButton.js");
const { draftAnnouncement, freshDraft, changeFacts } = await import("./AnnouncementDraft.js");
const { SubmissionConfigs } = await import("../submissions/SubmissionConfigs.js");
const { PublishButton } = await import("../components/buttons/PublishButton.js");
const { PublishAddSummaryModal } = await import("../components/modals/PublishAddSummaryModal.js");
const { publishFromInteraction } = await import("../interaction/PublishSubmission.js");

function fixture() {
    const holder = fakeGuild(["aiAnnouncements", "quietBot"]);
    const config = new ConfigManager("unused.json");
    config.setConfig(SubmissionConfigs.NAME, "Sorter");
    const revision = { id: "100000000000000000", records: { description: "A filter" }, styles: {}, timestamp: 42 };
    const queue = new WorkQueue();
    const posted: boolean[] = [];
    const submission = {
        getGuildHolder: () => holder, getConfigManager: () => config, getId: () => "100000000000000001",
        getRevisionsManager: () => ({
            getCurrentRevision: () => revision, getRevisionById: async () => revision,
        }),
        run: queue.run.bind(queue), save: async () => {}, isPublishable: () => true,
        publish: async (silent: boolean, _refresh: boolean, _images: boolean, _details: unknown, status: (text: string) => Promise<void>) => {
            posted.push(silent);
            await status("Updating files");
            config.setConfig(SubmissionConfigs.POST, {
                forumId: "1", threadId: "2", threadURL: "https://discord.com/channels/1/2", continuingMessageIds: [], uploadMessageId: "3",
            });
        },
    } as unknown as Submission;
    Object.assign(holder, {
        getSchemaStyles: () => ({}),
        getRepositoryManager: () => ({ findEntryBySubmissionId: async () => null }),
        getSubmissionsManager: () => ({ getSubmission: async () => submission }),
        getBot: () => ({ models: { client: () => null } }),
    });
    type Event = { type: string; flags?: number; content?: string; allowedMentions?: { users?: string[]; parse?: string[] } };
    const events: Event[] = [], modals: { custom_id: string }[] = [];
    const button = {
        channelId: submission.getId(), member: {}, inCachedGuild: () => true, inGuild: () => true,
        user: { id: "tester" }, memberPermissions: { has: () => true },
        deferReply: async (event: Event) => events.push({ ...event, type: "defer" }),
        reply: async (event: Event) => events.push({ ...event, type: "reply" }),
        editReply: async (event: Event) => events.push({ ...event, type: "progress" }),
        deleteReply: async () => {}, followUp: async (event: Event) => events.push({ ...event, type: "follow" }),
        showModal: async (modal: { toJSON(): { custom_id: string } }) => modals.push(modal.toJSON()),
    } as unknown as ButtonInteraction;
    const submit = {
        ...button, fields: { getTextInputValue: () => "Check the hopper", getStringSelectValues: () => ["git"] },
    } as unknown as ModalSubmitInteraction;
    return { holder, config, revision, queue, button, submit, events, modals, posted, submission };
}

test("a first press without a cached draft finishes via the dispatcher and opens the manual fallback", { timeout: 1200 }, async () => {
    const f = fixture();
    const control = new PublishButton();
    const execute = () => control.execute(f.holder, f.button);
    await (control.queuesTarget ? execute() : f.queue.run(execute));
    assert.deepEqual(f.posted, []);
    assert.ok(await freshDraft(f.submission));
    assert.equal(f.events[0].flags, MessageFlags.Ephemeral);
    await new AnnouncementOpenButton().execute(f.holder, f.button);
    const modal = new PublishAddSummaryModal();
    const basis = modal.customId.read(splitCustomId(f.modals[0].custom_id).args);
    assert.equal(typeof basis, "string");
    await f.queue.run(() => modal.execute(f.holder, f.submit, basis!));
    assert.deepEqual(f.posted, [true]);
    const receipt = f.events.at(-1)!;
    assert.equal(receipt.type, "follow");
    assert.match(receipt.content!, /published the submission silently/);
    assert.equal(receipt.flags, undefined);
    assert.deepEqual(receipt.allowedMentions, { parse: [], users: [] });
});

test("a rename without a revision invalidates a generated announcement on open and on submit", async () => {
    const f = fixture();
    const draft = await draftAnnouncement(f.submission);
    assert.ok(draft);
    f.config.setConfig(SubmissionConfigs.NAME, "Updated sorter");
    assert.equal(await freshDraft(f.submission), null);
    await new AnnouncementOpenButton().execute(f.holder, f.button);
    assert.equal(f.modals[0].custom_id, "publish-add-summary-mdl|draft-edit-100000000000000000");
    await new PublishAddSummaryModal().execute(f.holder, f.submit, draft.basis);
    assert.deepEqual(f.posted, []);
    assert.match(f.events.at(-1)!.content!, /changed/);
});

test("quiet first publishes and editor overrides keep progress private and post only one public receipt", async () => {
    const f = fixture();
    f.holder.getConfigManager().setConfig(GuildConfigs.BOT_FEATURES, ["quietBot"]);
    await new PublishButton().execute(f.holder, f.button);
    assert.deepEqual(f.posted, [false]);
    assert.equal(f.events[0].flags, MessageFlags.Ephemeral);
    assert.equal(f.events.filter(event => event.type === "follow").length, 1);
    assert.deepEqual(f.events.at(-1)?.allowedMentions?.users, []);
    assert.match(f.events.at(-1)?.content ?? "", /https:\/\/discord.com/);
    f.holder.getConfigManager().setConfig(GuildConfigs.BOT_FEATURES, []);
    await publishFromInteraction(f.submission, f.button);
    assert.deepEqual(f.events.at(-1)?.allowedMentions?.users, ["tester"]);
});

test("a manual publish confirmation also expires on an edit and a legacy id still decodes", async () => {
    const f = fixture();
    f.holder.getConfigManager().setConfig(GuildConfigs.BOT_FEATURES, []);
    const modal = new PublishAddSummaryModal();
    const control = modal.getBuilder(undefined, f.revision.id).toJSON().custom_id;
    const basis = modal.customId.read(splitCustomId(control).args);
    assert.equal(basis, "edit-" + f.revision.id);
    assert.equal(modal.customId.read([]), undefined);
    assert.equal(modal.customId.read(["draft-edit-invalid"]), null);
    f.revision.id = "100000000000000003";
    await modal.execute(f.holder, f.submit, basis!);
    assert.deepEqual(f.posted, []);
    assert.match(f.events.at(-1)?.content ?? "", /changed/);
    const fresh = modal.getBuilder(undefined, f.revision.id).toJSON().custom_id;
    await modal.execute(f.holder, f.submit, modal.customId.read(splitCustomId(fresh).args)!);
    assert.deepEqual(f.posted, [false]);
});


test("archive filename prefixes are not design changes, and real file or verdict changes invalidate the draft", async ()=>{
    const f = fixture();
    const attachment = {id:"file",name:"sorter.litematic",hash:"a".repeat(64),canDownload:true} as import("../submissions/Attachment.js").Attachment;
    const prior = {updatedAt:1,code:"FLS010",name:"Sorter",records:f.revision.records,authors:[],tags:[],images:[],
        attachments:[{...attachment,name:"FLS010_sorter.litematic"}]};
    Object.assign(f.holder,{getRepositoryManager:()=>({findEntryBySubmissionId:async()=>({entry:{getData:()=>prior}})})});
    f.config.setConfig(SubmissionConfigs.ATTACHMENTS,[attachment]);
    const unchanged = await changeFacts(f.submission);
    assert.deepEqual(unchanged.facts.filesAdded,[]);
    assert.deepEqual(unchanged.facts.filesRemoved,[]);
    assert.deepEqual(unchanged.facts.filesReplaced,[]);
    await draftAnnouncement(f.submission);
    f.config.setConfig(SubmissionConfigs.ATTACHMENTS,[{...attachment,hash:"b".repeat(64)}]);
    const replaced = await changeFacts(f.submission);
    assert.deepEqual(replaced.facts.filesReplaced,["FLS010_sorter.litematic"]);
    assert.equal(await freshDraft(f.submission),null);
    const fallback = await draftAnnouncement(f.submission);
    assert.equal(fallback?.source,"facts");
    assert.equal(fallback?.title,"updated files");
    f.config.setConfig(SubmissionConfigs.CREA_RECORD, {id:"A".repeat(22),people:1,conversations:1,lastActivity:5,
        counts:{pass:1,fail:0,superseded:2,mixed:0,unrated:0,invalid:0,unknown:0,untested:0,changed:0}});
    assert.equal(await freshDraft(f.submission),null);
});

test("a test arriving after the standalone summary form opened requires a fresh publication review", async ()=>{
    const f = fixture();
    const draft = (await draftAnnouncement(f.submission))!;
    const bot = f.holder.getBot();
    Object.assign(f.holder,{getBot:()=>({...bot,getCreaGrantKey:()=>true})});
    f.holder.getConfigManager().setConfig(GuildConfigs.CREA_FEATURES,["testWithCrea","publishToCrea"]);
    f.config.setConfig(SubmissionConfigs.CREA_RECORD, {id:"A".repeat(22),people:1,conversations:1,lastActivity:5});
    await new PublishAddSummaryModal().execute(f.holder,f.submit,draft.basis);
    assert.deepEqual(f.posted,[]);
    assert.match(f.events.at(-1)?.content ?? "",/review the saved Crea session/);
});

test("publication form limits apply only to servers that use publication review",async ()=>{
    const {EditorPowersCommand} = await import("../commands/EditorPowersCommand.js");
    const holder = fakeGuild();
    const limits = () => {
        const command = new EditorPowersCommand().getBuilder(holder).toJSON();
        const publish = command.options?.find(option=>option.name==="publish");
        assert.ok(publish && "options" in publish && publish.options);
        return publish.options.slice(0,2).map(option=>"max_length" in option ? option.max_length : undefined);
    };
    assert.deepEqual(limits(),[undefined,undefined]);
    holder.getConfigManager().setConfig(GuildConfigs.CREA_FEATURES,["testWithCrea"]);
    assert.deepEqual(limits(),[undefined,undefined]);
    holder.getConfigManager().setConfig(GuildConfigs.CREA_FEATURES,["testWithCrea","publishToCrea"]);
    assert.deepEqual(limits(),[200,1000]);
    holder.getConfigManager().setConfig(GuildConfigs.CREA_FEATURES,[]);
    holder.getConfigManager().setConfig(GuildConfigs.BOT_FEATURES,["aiAnnouncements"]);
    assert.deepEqual(limits(),[200,1000]);
});
