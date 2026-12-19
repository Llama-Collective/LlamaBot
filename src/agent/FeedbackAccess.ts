import { isFeatureOn } from "../features/Features.js";
import { explicitlyMentions } from "../guild/ChatStart.js";
import type { Submission } from "../submissions/Submission.js";
import { SubmissionConfigs } from "../submissions/SubmissionConfigs.js";
import { visibleFeedback } from "./FeedbackDisplay.js";

/** The panel, private controls and review queue must agree on which feedback is still active. */
export function feedbackFor(submission: Submission) {
    const holder = submission.getGuildHolder();
    return visibleFeedback(submission.getConfigManager().getConfig(SubmissionConfigs.FEEDBACK),
        isFeatureOn(holder, "submissionAgent"), isFeatureOn(holder, "archiveHealth"), isFeatureOn(holder, "messageMenu"));
}

const reviewed = new WeakMap<Submission, Set<string>>();

/** Called inside the submission queue by More. Older versions could file a bot request as
 * reviewer feedback. Only dismiss a verified original, leaving the history available to reopen. */
export async function dismissOldBotRequests(submission: Submission): Promise<boolean> {
    const holder = submission.getGuildHolder();
    if (!isFeatureOn(holder, "submissionAgent")) return false;
    const cfg = submission.getConfigManager();
    const items = cfg.getConfig(SubmissionConfigs.FEEDBACK);
    const labels = cfg.getConfig(SubmissionConfigs.MESSAGE_LABELS);
    const seen = reviewed.get(submission) ?? new Set<string>();
    const candidates = items.filter(item => item.state === "open" && item.source === "agent" && !item.report &&
        !item.correctedBy && item.messageId !== submission.getId() && !seen.has(item.messageId) &&
        (!labels[item.messageId] || labels[item.messageId].by === "agent"));
    if (!candidates.length) return false;
    const thread = await submission.getSubmissionChannel(true);
    if (!thread || thread.archived || thread.locked) return false;
    reviewed.set(submission, seen);
    const directed = new Set<string>();
    const ids = [...new Set(candidates.map(item => item.messageId))].slice(0, 4);
    await Promise.all(ids.map(async id => {
        const message = await thread.messages.fetch({ message: id, cache: false, force: true }).catch(() => null);
        if (!message || message.channelId !== submission.getId() || message.id !== id || message.author.bot) return;
        if (seen.size < 256) seen.add(id);
        if (message.editedTimestamp || !candidates.some(item => item.messageId === id && item.authorId === message.author.id)) return;
        if (explicitlyMentions(message.content, message.client.user.id, message.guild?.members.me?.roles.botRole?.id)) directed.add(id);
    }));
    if (!directed.size) return false;
    const updated = { ...labels };
    for (const id of directed) updated[id] = { label: "status", by: "agent" };
    cfg.setConfig(SubmissionConfigs.MESSAGE_LABELS, updated);
    cfg.setConfig(SubmissionConfigs.FEEDBACK, items.map(item => candidates.includes(item) && directed.has(item.messageId)
        ? { ...item, state: "dismissed" as const, resolvedAt: Date.now(), resolution: { note: "Request to LlamaBot" } } : item));
    await submission.save();
    return true;
}
