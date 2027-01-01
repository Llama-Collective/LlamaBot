import { groupPosts, reference, refine, receiptKey } from "../conversation/ImportPlan.js";
import { screenText } from "../testing/ScreenText.js";
import { clarify } from "../conversation/ImportRequests.js";
import { Job, listJobs } from "../staff/Jobs.js";
import { jobRequest, jobsMessage } from "../staff/JobControls.js";
import { staffRequest } from "../staff/Requests.js";
import fs from "node:fs/promises";
import path from "node:path";
import { ChannelType, SnowflakeUtil, type Message, type ThreadChannel } from "discord.js";
import type { GuildHolder } from "../GuildHolder.js";
import { BotStateConfigs } from "../features/BotState.js";
import { SetAttachmentsMenu } from "../components/menus/SetAttachmentsMenu.js";
import { snapshot } from "../conversation/ConversationHistory.js";
import { makeConversationSubmission } from "../conversation/ConversationSubmission.js";
import { SubmissionConfigs } from "../submissions/SubmissionConfigs.js";
import { check, cleanupExample, TEST_GUILD, waitFor, withScenarioCleanup } from "./scenarioKit.js";

/** Exercise the Discord side of an authorized selection. Both source messages belong to this disposable test run.
 * The gateway deliberately ignores bots, so staff permissions, message selection and refusal are covered locally. */
export async function checkConversation(holder: GuildHolder, thread: ThreadChannel, update: Message): Promise<void> {
    const botId = holder.getBot().client.user!.id;
    const forum = await holder.getGuild().channels.fetch(holder.getSubmissionsChannelId());
    const starter = await thread.fetchStarterMessage({ force: true });
    if (holder.getGuildId() !== TEST_GUILD || !forum || forum.type !== ChannelType.GuildForum || thread.parentId !== forum.id ||
        thread.ownerId !== botId || starter?.author.id !== botId || update.channelId !== thread.id || update.author.id !== botId) {
        throw new Error("Refusing to use live conversation content for a staging check.");
    }
    const title = `Scenario conversation ${thread.id}`;
    const selected = {
        requester: botId, command: SnowflakeUtil.generate().toString(), channel: thread.id, title,
        rows: [snapshot(starter), snapshot(update)], range: { start: starter.id, end: update.id },
        destination: { forum, attach: true }, refresh: async () => ({ forum, attach: true }),
    };
    const key = `${thread.id}/${starter.id}/${update.id}`;
    const receipts = () => holder.getBotState().getConfig(BotStateConfigs.CONVERSATION_THREADS);
    const job = new Job(holder, { kind: "Conversation import", channel: thread.id, owner: botId });
    job.progress("Reading example messages", 2, 2);
    try {
        const rows = selected.rows.map((row, i) => reference(thread.id, row, "Title: Demonstration " + (i + 1)));
        const groups = groupPosts([{ channel: thread.id, rows }], "heading");
        check("the planner distinguishes two examples", groups.length === 2 && groups[0].rows[0].id === starter.id);
        const response = await job.run(() => clarify(holder,
            "Both messages are parts of one design. Please group everything into a single draft.", groups, 1));
        check("(model) an editor can clarify the grouping without creating anything",
            (response.kind === "group" && response.by === "together" || response.kind === "merge") && !receipts()[key]);
        refine(groups, { kind: "merge", spec: "1 2" }, 0);
        check("merging the examples preserves the exact original links", groups.length === 1 && receiptKey(groups[0]) === key);
        const self = holder.getGuild().members.me!;
        const screen = await jobsMessage(holder, self, job.id, 1);
        check("the job view exposes progress and the exact cancellation target to the requesting account",
            screenText(screen).includes(job.id) && screenText(screen).includes("2/2") && JSON.stringify(screen.components).includes("cancel:" + job.id) &&
            jobRequest("cancel job " + job.id)?.id === job.id);
        check("the staff router resolves this submission from another channel",
            staffRequest("hold " + thread.url + " because synthetic example", holder.getGuildId())?.target === thread.id);
        job.wait("Checking import preview", () => {});
        job.stop();
        check("a cancelled import leaves no active job or receipt", !listJobs(holder).includes(job) && !receipts()[key]);
    } finally {
        if (job.active) job.finish("failed");
    }
    if (receipts()[key]) throw new Error("The staging source already has a submission.");
    await withScenarioCleanup(async () => {
        const created = await makeConversationSubmission(holder, selected);
        const post = created.thread;
        const message = await post.fetchStarterMessage({ force: true });
        check("a conversation produces an ordinary linked forum submission", !created.reused && post.name === title &&
            post.parentId === forum.id && !!message?.content.includes(starter.url) && message.content.includes(update.url), post.id);
        const submission = await holder.getSubmissionsManager().getSubmission(post.id);
        if (!submission) throw new Error("Missing conversation submission");
        const config = submission.getConfigManager();
        const source = config.getConfig(SubmissionConfigs.CONVERSATION);
        check("the conversation keeps both sources and no automatic credit, endorsement or publication",
            source?.requestedBy === botId && source.messages.join() === [starter.id, update.id].join() &&
            config.getConfig(SubmissionConfigs.AUTHORS) === null && config.getConfig(SubmissionConfigs.ENDORSERS).length === 0 &&
            config.getConfig(SubmissionConfigs.STATUS) === "new" && !submission.isPublishable());
        const revision = submission.getRevisionsManager().getCurrentRevision();
        const draft = revision && await submission.getRevisionsManager().getRevisionById(revision.id);
        check("the immediately editable draft has support in the selected conversation", !!draft && !!draft.messageIds.length &&
            Object.keys(draft.records).length > 0 && !!source?.evidence.length && source.evidence.every(id => source.messages.includes(id)),
            created.generated ? "model" : "fallback");
        const files = await submission.getAttachments();
        const originals = [...starter.attachments.values(), ...update.attachments.values()].map(file =>
            file.name === "example.zip" ? "example.crea.zip" : file.name);
        check("all uploads are copied and selectable with their original uploader", originals.length >= 3 && message?.attachments.size === originals.length &&
            source?.uploads.length === originals.length && originals.every(name =>
                files.some(file => file.name === name && "id" in file.author && file.author.id === botId)), files.map(file => file.name).join(", "));
        const sessions = originals.filter(name => name.endsWith(".crea.zip"));
        if (sessions.length) {
            await waitFor("the conversation session previews", async () =>
                Object.keys(config.getConfig(SubmissionConfigs.STARTER_ZIPS)).length === sessions.length, 60_000);
            const options = (await new SetAttachmentsMenu().getBuilderOrNull(submission))?.toJSON().options;
            check("the live conversation picker shows each copied Crea session and its metadata",
                sessions.every(name => options?.some(option => option.label === name && option.description?.includes("Light") &&
                    option.description.includes("up to tick 3"))));
        }
        const panelId = config.getConfig(SubmissionConfigs.STATUS_MESSAGE_ID);
        const panel = panelId && await post.messages.fetch({ message: panelId, force: true });
        check("the conversation panel links back to its source and offers checklist controls",
            !!panel && !!panel.embeds[0]?.description?.includes(starter.url) && panel.components.length > 0);
        const checklist = await waitFor("the conversation checklist", async () =>
            config.getConfig(SubmissionConfigs.PENDING_CHANGES).find(item => item.kind === "checklist"), 120_000);
        check("(model) the checklist is pending and does not credit the bot", !!checklist && checklist.forUser === selected.requester &&
            !checklist.authors?.length && config.getConfig(SubmissionConfigs.AUTHORS) === null);
        await submission.run(() => submission.save());
        const repeated = await makeConversationSubmission(holder, selected);
        check("a repeated conversation request reuses the same Discord post", repeated.reused && repeated.thread.id === post.id);
        check("the source messages and attachments are still intact", (await thread.fetchStarterMessage({ force: true }))?.attachments.size === starter.attachments.size &&
            (await thread.messages.fetch({ message: update.id, force: true })).attachments.size === update.attachments.size);
    }, async () => {
        const id = receipts()[key];
        if (id) {
            const post = await holder.getGuild().channels.fetch(id);
            if (!post?.isThread() || post.name !== title) throw new Error("Refusing to remove an unrelated conversation submission.");
            const folder = path.join(holder.getGuildFolder(), "submissions", id);
            await cleanupExample(holder, post);
            const gone = await waitFor("conversation submission cleanup", async () =>
                !receipts()[key] && !await fs.access(folder).then(() => true, () => false), 30_000);
            check("conversation cleanup removed the temporary submission and its receipt", !!gone);
        }
    });
}
