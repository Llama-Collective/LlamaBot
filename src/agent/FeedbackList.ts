import { submissionContact } from "../submissions/SubmissionContact.js";
import { ChannelType, type Message, type Snowflake } from "discord.js";
import { z } from "zod";
import { isFeatureOn } from "../features/Features.js";
import { explicitlyMentions } from "../guild/ChatStart.js";
import { discussionText } from "../guild/ChatText.js";
import type { Submission } from "../submissions/Submission.js";
import { SubmissionConfigs } from "../submissions/SubmissionConfigs.js";
import { onRevisionPosted, onSubmissionMessage } from "../submissions/SubmissionHooks.js";
import { postToMarkdown } from "../utils/MarkdownUtils.js";
import { addSuggestion, suggestionsOn } from "../review/Suggestions.js";
import { testingTagSuggestion } from "../review/TestingTags.js";
import { runAgent } from "./Agent.js";
import { applyFeedbackBatch, type BatchMessage } from "./FeedbackRules.js";
import { onFreshSubmission } from "./PendingStore.js";
import { readTools } from "./ReadTools.js";

/**
 * The feedback list the agent keeps (decision 72, submissionAgent): a few minutes after the thread goes quiet, or
 * after a revision, the agent reads what is new since its last reading, labels each message (decision 28), adds the
 * feedback and questions it finds, and marks resolved what a reply or a revision answered. Nothing is posted: the list
 * shows in the panel, and anyone involved can correct it there or with the "LlamaBot…" menu. A long off-topic exchange
 * becomes a suggestion on the staff board (decision 73), never a message in the thread.
 */

/** Quiet time before a batch, and the longest a busy thread waits for one. */
const QUIET_MS = 3 * 60_000;
const MAX_WAIT_MS = 15 * 60_000;
/** The most messages one batch reads. */
const BATCH_MESSAGES = 60;

const ANSWER = z.object({
    labels: z.array(z.object({
        messageId: z.string(),
        label: z.enum(["feedback", "question", "answer", "file", "status", "chatter"]),
    })).describe("One label per new message: feedback (a request or criticism about the device or post), question (asks something), answer (answers a question), file (mostly shares a file), status (endorsing, approving, procedural), chatter (anything else)."),
    newItems: z.array(z.object({
        messageId: z.string(),
        kind: z.enum(["feedback", "question"]),
        text: z.string().describe("The point in at most 25 words, in plain words, e.g. \"asks what happens when the output chest is full\"."),
        addressedTo: z.string().describe("\"author\" when the post's authors should act or answer; \"reviewers\" when an author asks the reviewers; else the user id of the one person asked."),
    })).describe("Only points someone still has to act on or answer. Leave out thanks, agreement and chatter."),
    resolved: z.array(z.object({
        itemId: z.string(),
        messageId: z.string().nullable().describe("The new message that answered or settled it, if one did."),
        revisionId: z.string().nullable().describe("The edit in latest_edit that addressed it, if one did."),
        note: z.string().describe("How it was settled, at most 15 words."),
    })).describe("Open items (from open_items) that a new message or the latest edit clearly settled."),
    offTopic: z.object({
        fromMessageId: z.string(),
        toMessageId: z.string(),
        reason: z.string(),
    }).nullable().describe("A long run of consecutive new messages that is not about this submission at all, else null."),
    testReport: z.object({
        outcome: z.enum(["working", "broken", "outdated"]),
        messageId: z.string(),
        quote: z.string(),
    }).nullable().describe("Only an explicit first-hand test result for the current build. Quote 8 to 300 characters of the message exactly. Return null for guesses, plans, contradictory evidence or no report."),
});

const INSTRUCTIONS = `Triage Minecraft submission feedback. Label each new message against the post, open items and latest edit. Add unresolved requests, criticism or questions once. Resolve only on clear new evidence. Flag only long consecutive off-topic runs. Look up referenced posts if needed.`;

const timers = new Map<string, { timer: NodeJS.Timeout; since: number }>();

function key(submission: Submission): string {
    return `${submission.getGuildHolder().getGuildId()}:${submission.getId()}`;
}

/** A batch a few minutes after the last activity, and never later than MAX_WAIT_MS after the first. */
export function scheduleFeedbackBatch(submission: Submission, now = Date.now()): void {
    const at = key(submission);
    const pending = timers.get(at);
    const since = pending?.since ?? now;
    if (pending) clearTimeout(pending.timer);
    const delay = Math.max(0, Math.min(QUIET_MS, since + MAX_WAIT_MS - now));
    timers.set(at, {
        since,
        timer: setTimeout(() => {
            timers.delete(at);
            runFeedbackBatch(submission).catch(error => console.error("Feedback batch failed:", error));
        }, delay),
    });
}

/** A written request to LlamaBot is a tool interaction. A plain reply may be real feedback. */
export function feedbackText(message: Message, readBotMessages = false): string | undefined {
    if (readBotMessages) return !message.system && message.content && !message.content.startsWith("-# ") ? message.content : undefined;
    const text = discussionText(message);
    if (text === undefined || explicitlyMentions(message.content, message.client.user.id, message.guild?.members.me?.roles.botRole?.id)) return;
    return text;
}

function line(message: Message, text: string, authors: ReadonlySet<string>): string {
    const role = authors.has(message.author.id) ? "author" : "other";
    const reply = message.reference?.messageId ? ` (reply to ${message.reference.messageId})` : "";
    const files = message.attachments.size > 0 ? ` [files: ${[...message.attachments.values()].map(file => file.name).join(", ")}]` : "";
    return `${message.id} | ${message.author.id} ${message.author.displayName} (${role})${reply}: ${text.replace(/\s+/g, " ").slice(0, 800)}${files}`;
}

/**
 * Reads what is new since the last batch and updates the list. Runs outside the work queue; writes inside it.
 * `readBotMessages` is for the staging scenario only, whose messages are all the bot's own; the bot's messages are
 * otherwise never read as feedback.
 */
export async function runFeedbackBatch(submission: Submission, readBotMessages = false): Promise<void> {
    const holder = submission.getGuildHolder();
    if (!isFeatureOn(holder, "submissionAgent")) return;
    const thread = await submission.getSubmissionChannel(true).catch(() => null);
    if (!thread) return;
    const config = submission.getConfigManager();
    // The first batch starts after the starter message (the thread's id).
    const after = config.getConfig(SubmissionConfigs.LABELLED_UNTIL) || thread.id;
    const fetched = await thread.messages.fetch({ after, limit: BATCH_MESSAGES }).catch(() => null);
    if (!fetched) return;
    const all = [...fetched.values()].sort((a, b) => a.createdTimestamp - b.createdTimestamp);
    const messages = all.flatMap(message => {
        const text = feedbackText(message, readBotMessages);
        return text === undefined ? [] : [{ message, text }];
    });
    const last = all[all.length - 1]?.id;

    const contact = submissionContact(submission, thread.ownerId);
    const authorIds = [...new Set([
        ...(config.getConfig(SubmissionConfigs.AUTHORS) ?? []).flatMap(author => "id" in author && author.id ? [author.id] : []),
        ...(contact ? [contact] : []),
    ])];
    const agentState = config.getConfig(SubmissionConfigs.AGENT);
    const feedbackAt = agentState?.feedbackAt ?? 0;
    const currentData = await submission.getRevisionsManager().getDraft();
    const changed = currentData && feedbackAt > 0 && currentData.timestamp > feedbackAt ? currentData : null;
    const open = config.getConfig(SubmissionConfigs.FEEDBACK).filter(item => item.state === "open");
    const canResolve = changed && open.some(item => item.source === "agent" && !item.correctedBy && !item.report);
    if (messages.length === 0 && !canResolve) {
        if (last) await onFreshSubmission(submission, async fresh => {
            const fields = fresh.getConfigManager();
            if ((fields.getConfig(SubmissionConfigs.LABELLED_UNTIL) || thread.id) !== after) return;
            fields.setConfig(SubmissionConfigs.LABELLED_UNTIL, last);
            await fresh.save();
        });
        if (all.length === BATCH_MESSAGES && last && last !== after) scheduleFeedbackBatch(submission);
        return;
    }

    const authors = new Set(authorIds);
    const answer = await runAgent({
        holder,
        chargeTo: submission.getId(),
        instructions: INSTRUCTIONS,
        material: {
            post: currentData ? postToMarkdown(currentData.records, currentData.styles) : "(no draft yet)",
            authors: authorIds.join(", ") || "unknown",
            open_items: open.map(item => `${item.id} | ${item.kind} from ${item.authorId} to ${item.addressedTo}: ${item.text}`).join("\n") || "none",
            latest_edit: changed ? `${changed.id}: ${changed.summary ?? "updated"}` : "none",
            new_messages: messages.map(({ message, text }) => line(message, text, authors)).join("\n") || "none",
        },
        schema: ANSWER,
        estimate: 15_000,
        tools: readTools(holder, submission.getId()),
    });
    if (!answer) return;

    const report = answer.testReport;
    const evidence = report && messages.find(({ message }) => message.id === report.messageId && !message.author.bot)?.message;
    const forumId = config.getConfig(SubmissionConfigs.ARCHIVE_CHANNEL_ID);
    const forum = evidence && forumId && suggestionsOn(holder) ? await holder.getGuild().channels.fetch(forumId).catch(() => null) : null;
    const batch: BatchMessage[] = messages.map(({ message }) => ({ id: message.id, authorId: message.author.id, at: message.createdTimestamp }));
    await onFreshSubmission(submission, async fresh => {
        const freshConfig = fresh.getConfigManager();
        if (!isFeatureOn(holder, "submissionAgent") || (freshConfig.getConfig(SubmissionConfigs.LABELLED_UNTIL) || thread.id) !== after) return;
        if ((fresh.getRevisionsManager().getCurrentRevision()?.id ?? null) !== (currentData?.id ?? null)) {
            scheduleFeedbackBatch(fresh);
            return;
        }
        const result = applyFeedbackBatch(
            { items: freshConfig.getConfig(SubmissionConfigs.FEEDBACK), labels: freshConfig.getConfig(SubmissionConfigs.MESSAGE_LABELS) },
            answer,
            { messages: batch, authorIds, revisionIds: changed ? [changed.id] : [], now: Date.now() },
        );
        freshConfig.setConfig(SubmissionConfigs.FEEDBACK, result.items);
        freshConfig.setConfig(SubmissionConfigs.MESSAGE_LABELS, result.labels);
        if (last) freshConfig.setConfig(SubmissionConfigs.LABELLED_UNTIL, last as Snowflake);
        freshConfig.setConfig(SubmissionConfigs.AGENT, { tokens: 0, ...freshConfig.getConfig(SubmissionConfigs.AGENT), feedbackAt: Date.now() });
        if (report && evidence && forum?.type === ChannelType.GuildForum && suggestionsOn(holder)
            && currentData && evidence.createdTimestamp >= currentData.timestamp && result.labels[evidence.id]?.label !== "chatter"
            && fresh.getRevisionsManager().getCurrentRevision()?.id === currentData.id && freshConfig.getConfig(SubmissionConfigs.ARCHIVE_CHANNEL_ID) === forumId) {
            const tags = freshConfig.getConfig(SubmissionConfigs.TAGS);
            const suggestion = tags && testingTagSuggestion(report, evidence, currentData.id, tags.map(tag => tag.name), forum.availableTags.map(tag => tag.name));
            if (suggestion) addSuggestion(fresh, suggestion);
        }
        if (result.offTopic && suggestionsOn(fresh.getGuildHolder())) {
            addSuggestion(fresh, {
                kind: "move",
                text: `Move ${result.offTopic.count} off-topic messages out of the thread`,
                evidence: result.offTopic.reason,
                payload: { fromMessageId: result.offTopic.fromMessageId, toMessageId: result.offTopic.toMessageId },
            });
        }
        await fresh.save();
        await fresh.statusUpdated().catch(error => console.error("Failed to redraw the panel after the feedback batch:", error));
    });
    if (all.length === BATCH_MESSAGES && last && last !== after) scheduleFeedbackBatch(submission);
}

onSubmissionMessage("agent-feedback", async (submission, message) => {
    if (!isFeatureOn(submission.getGuildHolder(), "submissionAgent")) return;
    if (feedbackText(message) === undefined) return;
    scheduleFeedbackBatch(submission);
});

onRevisionPosted("agent-feedback", async (submission, _revision, meta) => {
    if (!isFeatureOn(submission.getGuildHolder(), "submissionAgent")) return;
    if (meta.source === "trivial") return;
    scheduleFeedbackBatch(submission);
});
