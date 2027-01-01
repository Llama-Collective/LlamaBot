import { ButtonStyle, MessageFlags, type AnyThreadChannel, type Message } from "discord.js";
import { isFeatureOn } from "../features/Features.js";
import { routeNotice } from "../notify/NoticePolicy.js";
import { Notifier } from "../notify/Notifier.js";
import { isThreadQuiet } from "../notify/ThreadQuiet.js";
import type { Submission } from "../submissions/Submission.js";
import { SubmissionConfigs as C } from "../submissions/SubmissionConfigs.js";
import { isOpenStatus } from "../submissions/SubmissionRules.js";
import type { Candidate } from "../submissions/SubmissionState.js";
import { retireOutput } from "../support/RemovalLimits.js";
import { button, buttons, silent } from "../ui/Design.js";
import { isCreditedAuthor } from "../utils/AuthorUtils.js";
import { CandidateIds, type UploadChoice } from "./CandidateIds.js";
import { decided, parseCandidateId } from "./CandidateRules.js";

export function uploadButton(choice: UploadChoice, multiple = false) {
    const review = choice.action === "review";
    return button(
        CandidateIds.prompt.write(choice),
        review ? (multiple ? "Choose files" : "Review file") : "Leave out",
        review ? ButtonStyle.Primary : ButtonStyle.Secondary
    );
}

export function uploadQuestion(messageId: string, multiple: boolean) {
    return {
        content: multiple ? "Should I include any of these files in the post?" : "Should I include this file in the post?",
        components: [
            buttons(uploadButton({ messageId, action: "review" }, multiple), uploadButton({ messageId, action: "skip" })),
        ],
        allowedMentions: silent,
        flags: MessageFlags.SuppressNotifications as const,
    };
}

function active(submission: Submission) {
    return (
        isFeatureOn(submission.getGuildHolder(), "fileCandidates") &&
        isOpenStatus(submission.getConfigManager().getConfig(C.STATUS)) &&
        !isThreadQuiet(submission)
    );
}

function files(submission: Submission) {
    return submission.getConfigManager().getConfig(C.CANDIDATES) ?? [];
}

/** Re-check the receipt and the reply, even for a prompt restored from disk. A file's source is never retired. */
function matchesReply(submission: Submission, reply: Message, source: string, id: string): boolean {
    const holder = submission.getGuildHolder();
    const bot = holder.getBot().client.user?.id;
    return (
        !!bot &&
        reply.author.id === bot &&
        !reply.webhookId &&
        reply.guildId === holder.getGuildId() &&
        reply.channelId === submission.getId() &&
        reply.id === id &&
        id !== source &&
        id !== submission.getId() &&
        reply.reference?.messageId === source &&
        reply.reference.channelId === submission.getId() &&
        reply.components.some(
            (row) =>
                "components" in row &&
                row.components.some(
                    (item) =>
                        "customId" in item && item.customId === CandidateIds.prompt.write({ messageId: source, action: "review" })
                )
        )
    );
}

/** Only a credited author's new upload gets a question. Other suggestions stay in Posted files. */
export async function askAboutUpload(submission: Submission, source: Message): Promise<void> {
    if (
        !active(submission) ||
        source.guildId !== submission.getGuildHolder().getGuildId() ||
        source.channelId !== submission.getId() ||
        source.id === source.channelId ||
        source.author.bot ||
        source.webhookId ||
        source.system ||
        !isCreditedAuthor(submission.getConfigManager().getConfig(C.AUTHORS), source.author.id)
    )
        return;
    const batch = files(submission).filter((c) => c.messageId === source.id && c.state === "open");
    if (!batch.length || batch.some((c) => c.promptId || c.authorId !== source.author.id)) return;
    if (routeNotice(submission.getGuildHolder(), "upload-prompt", source.channelId, isThreadQuiet(submission)) !== "post") return;
    const reply = await Notifier.reply("upload-prompt", source, uploadQuestion(source.id, batch.length > 1)).catch(() => null);
    if (!reply) return; // More → Posted files is still available.
    const cfg = submission.getConfigManager();
    cfg.setConfig(
        C.CANDIDATES,
        files(submission).map((c) => (c.messageId === source.id ? { ...c, promptId: reply.id } : c))
    );
    try {
        await submission.save();
    } catch (error) {
        if (matchesReply(submission, reply, source.id, reply.id))
            await retireOutput(submission.getGuildHolder(), reply, "Open More → Posted files to review these uploads.").catch(
                () => {}
            );
        throw error;
    }
    // An editor may already have used a different picker while the reply was in flight.
    if (source.channel.isThread()) await reconcileUploadPrompts(submission, source.channel);
}

export function currentUpload(submission: Submission, prompt: Message, messageId: string): boolean {
    const authors = submission.getConfigManager().getConfig(C.AUTHORS);
    return (
        active(submission) &&
        files(submission).some(
            (c) =>
                c.messageId === messageId &&
                c.state === "open" &&
                c.promptId === prompt.id &&
                isCreditedAuthor(authors, c.authorId)
        ) &&
        matchesReply(submission, prompt, messageId, prompt.id)
    );
}

function dismissed(c: Candidate, by?: string): Candidate {
    return by ? decided(c, "dismissed", by, Date.now()) : { ...c, state: "dismissed", decidedAt: Date.now() };
}

/** Only dismiss the still undecided files on the message being replied to. */
export async function leaveUploadOut(
    submission: Submission,
    prompt: Message,
    messageId: string,
    userId: string
): Promise<boolean> {
    if (!currentUpload(submission, prompt, messageId)) return false;
    const cfg = submission.getConfigManager();
    cfg.setConfig(
        C.CANDIDATES,
        files(submission).map((c) =>
            c.messageId === messageId && c.promptId === prompt.id && c.state === "open" ? dismissed(c, userId) : c
        )
    );
    await submission.save();
    if (prompt.channel.isThread()) await reconcileUploadPrompts(submission, prompt.channel, prompt);
    return true;
}

export async function uploadRemoved(submission: Submission, thread: AnyThreadChannel, sourceId: string): Promise<void> {
    if (thread.id !== submission.getId() || !files(submission).some((c) => c.messageId === sourceId && c.state === "open"))
        return;
    submission.getConfigManager().setConfig(
        C.CANDIDATES,
        files(submission).map((c) => (c.messageId === sourceId && c.state === "open" ? dismissed(c) : c))
    );
    await submission.save();
    await reconcileUploadPrompts(submission, thread);
}

/** Clear pending questions as soon as the thread is muted. Older uploads remain accessible in More. */
export async function retireQuietPrompts(submission: Submission): Promise<void> {
    if (!files(submission).some((c) => c.promptId) || !isThreadQuiet(submission)) return;
    const channel = await submission.getSubmissionChannel(true);
    if (channel) await reconcileUploadPrompts(submission, channel);
}

/** Also runs for changes made with the ordinary image/file pickers and for closed submissions.
 * A transient read or deletion failure keeps the receipt for the next refresh. */
export async function reconcileUploadPrompts(submission: Submission, thread: AnyThreadChannel, clicked?: Message): Promise<void> {
    if (
        !files(submission).length ||
        thread.id !== submission.getId() ||
        thread.guildId !== submission.getGuildHolder().getGuildId()
    )
        return;
    const cfg = submission.getConfigManager();
    const authors = cfg.getConfig(C.AUTHORS);
    const selected = new Set([...(cfg.getConfig(C.ATTACHMENTS) ?? []), ...(cfg.getConfig(C.IMAGES) ?? [])].map((f) => f.id));
    let changed = false;
    const receipts = new Map<string, string>();
    const remaining = new Set<string>();
    const current = files(submission).map((c) => {
        if (c.promptId) receipts.set(c.promptId, c.messageId);
        if (c.state !== "open") return c;
        const ids = parseCandidateId(c.id);
        if (
            ids &&
            ids.messageId === c.messageId &&
            selected.has(ids.attachmentId) &&
            !submission.imagesProcessing &&
            !submission.attachmentsProcessing
        ) {
            changed = true;
            return { ...c, state: "adopted" as const, decidedAt: Date.now() };
        }
        if (c.promptId && isCreditedAuthor(authors, c.authorId)) remaining.add(c.promptId);
        return c;
    });
    if (changed) {
        cfg.setConfig(C.CANDIDATES, current);
        await submission.save();
    }
    const keepOpen = active(submission);
    const finished = new Set<string>();
    for (const [id, source] of receipts) {
        if (keepOpen && remaining.has(id)) continue;
        try {
            const reply = clicked?.id === id ? clicked : await thread.messages.fetch({ message: id, force: true, cache: false });
            if (!matchesReply(submission, reply, source, id) || reply.pinned || reply.hasThread) continue;
            await retireOutput(submission.getGuildHolder(), reply, "This upload review is closed.");
            finished.add(id);
        } catch (error) {
            if ((error as { code?: number })?.code === 10008) finished.add(id);
        }
    }
    if (!finished.size) return;
    cfg.setConfig(
        C.CANDIDATES,
        files(submission).map((c) => {
            if (!c.promptId || !finished.has(c.promptId)) return c;
            const { promptId, ...rest } = c;
            return rest;
        })
    );
    await submission.save();
}
