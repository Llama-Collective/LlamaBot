import { editMessage } from "../ui/Outbound.js";
import { noPings } from "../staff/Access.js";
import { currentJob, JobStopped, withJob } from "../staff/Jobs.js";
import { MessageFlags, RESTJSONErrorCodes, type ForumThreadChannel, type Message } from "discord.js";
import type { GuildHolder } from "../GuildHolder.js";
import { BotStateConfigs } from "../features/BotState.js";
import { isFeatureOn } from "../features/Features.js";
import { Notifier } from "../notify/Notifier.js";
import type { Submission } from "../submissions/Submission.js";
import { SubmissionConfigs } from "../submissions/SubmissionConfigs.js";
import type { ConversationSource } from "../submissions/SubmissionState.js";
import { SubmissionStatus } from "../submissions/SubmissionStatus.js";
import { SubmissionTagNames } from "../submissions/SubmissionTags.js";
import { WorkQueue } from "../utils/WorkQueue.js";
import { destinationFor, type Destination } from "./ConversationAccess.js";
import { draftConversation, type ConversationDraft } from "./ConversationDraft.js";
import { copyConversationFiles } from "./ConversationFiles.js";
import { confirmConversation, readConversation, selectionFor } from "./ConversationHistory.js";
import { ConversationError, NeedsImport, sourceKey, type Range, type Request, type SourceMessage } from "./ConversationRules.js";

const queues = new WeakMap<GuildHolder, WorkQueue>();
const THREADS = BotStateConfigs.CONVERSATION_THREADS;

type Selection = {
    requester: string; command: string; channel: string; title?: string;
    rows: SourceMessage[]; range: Range; destination: Destination; receiptKey?: string;
    /** Recheck real Discord access and the selected messages immediately before posting. */
    refresh: () => Promise<Destination>;
};

function starter(guild: string, source: ConversationSource, draft: ConversationDraft, omitted: number): string {
    const url = (id: string) => `https://discord.com/channels/${guild}/${source.messageChannels?.[id] ?? source.channelId}/${id}`;
    const [first] = source.messages;
    const last = source.messages.at(-1)!;
    const links = first === last ? `[Source](<${url(first)}>)` : `[First](<${url(first)}>) → [last](<${url(last)}>) of ${source.messages.length} messages`;
    const files = omitted > 0 ? `\n${omitted} file${omitted === 1 ? " remains" : "s remain"} in the original discussion.` : "";
    const uploaders = [...new Set(source.uploads.map(file => file.by))];
    const shared = uploaders.length ? `\nFiles shared by ${uploaders.map(id => `<@${id}>`).join(", ")}.` : "";
    return `${links} · requested by <@${source.requestedBy}>\n\n${draft.summary}\n\n${draft.generated ? "AI draft" : "Draft from excerpts"}${draft.sampled ? " · sampled across the selection" : ""} · Check the details, confirm the designers and choose files in the panel.${shared}${files}`;
}

function needsDraft(submission: Submission): boolean {
    return submission.getConfigManager().getConfig(SubmissionConfigs.STATUS) === SubmissionStatus.NEW &&
        !submission.getRevisionsManager().getCurrentRevision();
}

/** Only confirmed deletion allows a replacement. Discord outages or lost access must never duplicate a post. */
async function previousThread(holder: GuildHolder, id: string): Promise<ForumThreadChannel | null> {
    const channel = await holder.getGuild().channels.fetch(id, { force: true }).catch(error => {
        if (error?.code === RESTJSONErrorCodes.UnknownChannel) return undefined;
        throw new ConversationError("I couldn’t check the existing submission. Try again when I can reach it.");
    });
    if (channel === undefined) return null;
    if (!channel || !channel.isThread() || channel.guildId !== holder.getGuildId() || channel.parentId !== holder.getSubmissionsChannelId() ||
        channel.ownerId !== holder.getBot().client.user?.id) throw new ConversationError("The existing submission needs a staff access check.");
    return channel as ForumThreadChannel;
}

/** Remove receipts only after Discord reports deletion, including cleanup of staging examples. */
export function forgetConversationThread(holder: GuildHolder, id: string): void {
    const state = holder.getBotState();
    const threads = state.getConfig(THREADS);
    if (Object.values(threads).includes(id)) {
        state.setConfig(THREADS, Object.fromEntries(Object.entries(threads).filter(([, thread]) => thread !== id)));
    }
}

type Result = { thread: ForumThreadChannel; reused: boolean; generated?: boolean };

/** Create a normal submission from an authorized selection. Serialize lookup, posting and registration per guild. */
export function makeConversationSubmission(holder: GuildHolder, selection: Selection): Promise<Result> {
    const queue = queues.get(holder) ?? new WorkQueue();
    queues.set(holder, queue);
    return queue.run(async () => {
        const job = currentJob(holder);
        job?.checkpoint();
        const { rows, range, channel, destination } = selection;
        if (!rows.length || !isFeatureOn(holder, "conversationSubmissions") || destination.forum.id !== holder.getSubmissionsChannelId()
            || destination.forum.guildId !== holder.getGuildId()) throw new ConversationError("Check the submissions forum settings and try again.");
        const key = selection.receiptKey ?? sourceKey(channel, rows, range);
        const exact = selection.receiptKey ?? `${channel}/${rows[0].id}/${rows.at(-1)!.id}`;
        const state = holder.getBotState();
        if (state.getUnreadableReason()) throw new ConversationError("I can’t check for earlier requests until staff repair the bot’s saved state.");
        const prior = state.getConfig(THREADS)[exact] ?? state.getConfig(THREADS)[key];
        const existing = prior ? await previousThread(holder, prior) : null;
        const manager = holder.getSubmissionsManager();
        if (existing) {
            const saved = await manager.getSubmission(existing.id);
            if (existing.archived || existing.locked || (saved && !needsDraft(saved))) return { thread: existing, reused: true };
        }

        job?.checkpoint();
        const draft = await draftConversation(holder, rows, selection.title);
        job?.checkpoint();
        const copied = !existing && destination.attach ? await copyConversationFiles(holder, rows, channel) : null;
        job?.checkpoint();
        const { forum, attach } = await selection.refresh();
        if (forum.id !== destination.forum.id || forum.guildId !== holder.getGuildId() || !isFeatureOn(holder, "conversationSubmissions")) {
            throw new ConversationError("The submissions settings changed. Please check them and try again.");
        }
        const uploads = attach && copied ? copied.uploads : [];
        const contributors = [...new Set(rows.filter(row => !row.relayed).map(row => row.authorId))];
        const uploaders = [...new Set(uploads.map(file => file.by).filter(id => contributors.includes(id)))];
        const otherChannels = rows.filter(row => row.channelId && row.channelId !== channel);
        const source: ConversationSource = {
            requestedBy: selection.requester, requestId: selection.command, channelId: channel,
            ...(otherChannels.length ? { messageChannels: Object.fromEntries(otherChannels.map(row => [row.id, row.channelId!])) } : {}),
            messages: rows.map(row => row.id), evidence: draft.evidence, contributors,
            candidates: uploaders.length ? uploaders : contributors.slice(0, 1), uploads,
        };
        const omitted = attach && copied ? copied.omitted : rows.reduce((n, row) => n + row.files.length, 0);
        const tag = forum.availableTags.find(tag => tag.name === SubmissionTagNames.NEW);
        const create = async (): Promise<Result> => {
            const thread = existing ?? await Notifier.forumPost("command-output", forum, {
                name: draft.title, appliedTags: tag ? [tag.id] : [],
                message: {
                    content: starter(holder.getGuildId(), source, draft, omitted),
                    files: attach && copied ? copied.files : [], allowedMentions: noPings, flags: [MessageFlags.SuppressNotifications],
                },
            });
            // Remember Discord's id before any secondary action. A retry can finish a failed panel or first draft in place.
            state.setConfig(THREADS, { ...state.getConfig(THREADS), [key]: thread.id, [exact]: thread.id });
            try { await state.saveConfigOrThrow(); }
            catch { throw new ConversationError(`[The submission](<${thread.url}>) exists, but its receipt could not be saved. Check storage before retrying.`); }
            try {
                const { submission } = await manager.getOrMakeSubmission(thread.id);
                await submission.run(async () => {
                    if (!needsDraft(submission)) return;
                    const original = submission.getConfigManager().getConfig(SubmissionConfigs.CONVERSATION);
                    await submission.init({ source: original ?? source, records: draft.records });
                });
            } catch {
                console.error(`Could not finish initializing conversation submission ${thread.id}.`);
                throw new ConversationError(`[The submission](<${thread.url}>) exists, but setup was interrupted. Repeat the request to finish it.`);
            }
            return { thread, reused: !!existing, generated: draft.generated };
        };
        return job ? job.commit(create) : create();
    });
}

/** One quiet reply, edited into the receipt. Never feed a staff action back into chat, even on refusal. */
export async function handleConversationRequest(holder: GuildHolder, message: Message<true>, request: Request, managed: boolean): Promise<Range | null> {
    const originalContent = message.content;
    let progress: Message | undefined;
    const answer = (content: string) => progress ? editMessage(progress, { content, allowedMentions: noPings })
        : Notifier.reply("command-output", message, { content, allowedMentions: noPings, flags: [MessageFlags.SuppressNotifications] });
    let receipt: string;
    let range: Range | undefined;
    try {
        const destination = await destinationFor(holder, message);
        receipt = await withJob(holder, { kind: "Conversation draft", channel: message.channelId, owner: message.author.id }, async job => {
            job.progress("Reading the selection");
            const bounds = selectionFor(holder, message, request, managed);
            range = bounds;
            const rows = await readConversation(message, bounds);
            job.progress("Drafting", rows.length);
            progress = await answer(`Preparing a draft from ${rows.length} message${rows.length === 1 ? "" : "s"}…`);
            const { thread, reused } = await makeConversationSubmission(holder, {
                requester: message.author.id, command: message.id, channel: message.channelId, title: request.title, range: bounds, rows, destination,
                refresh: async () => {
                    const access = await destinationFor(holder, message);
                    await confirmConversation(message, originalContent, rows);
                    return access;
                },
            });
            return `${reused ? "Already submitted" : "Draft created"} · [Open the submission](<${thread.url}>)`;
        });
    } catch (error) {
        if (error instanceof NeedsImport && range && !progress) return range;
        if (!(error instanceof ConversationError || error instanceof JobStopped)) console.error(`Conversation request ${message.id} failed (${error instanceof Error ? error.name : "unknown error"}).`);
        receipt = error instanceof ConversationError || error instanceof JobStopped ? error.message : "I couldn’t prepare this submission. Check my permissions and try again.";
    }
    await answer(receipt).catch(() => console.warn(`Could not reply to conversation request ${message.id}.`));
    return null;
}
