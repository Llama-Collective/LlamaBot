import { ButtonBuilder, ButtonStyle, escapeMarkdown } from "discord.js";
import { FeedbackIds, listOrder } from "../../agent/FeedbackDisplay.js";
import { feedbackFor } from "../../agent/FeedbackAccess.js";
import { modelText } from "../../guild/ChatText.js";
import { clip } from "../../ui/Design.js";
import { registerPanelSection } from "../PanelSections.js";
import type { FeedbackItem } from "../SubmissionState.js";

const NAMED = 3;
const id = /^\d{15,20}$/;

/** A short, clickable excerpt. Keep masked content, pings and expiring links off the public checklist. */
function excerpt(item: FeedbackItem, guild: string, thread: string): string {
    if (item.report) return "A reader reported a problem with the published post.";
    const plain = modelText(item.text.replace(/\|\|[\s\S]*?(?:\|\||$)/g, "…"))
        .replace(/https?:\/\/\S+|<[@#:][^>]*>|@(?:everyone|here)\b/gi, "…")
        .replace(/[\[\]<>@\u0000-\u001f\u202a-\u202e\u2066-\u2069]/g, " ")
        .replace(/\s+/g, " ")
        .trim();
    const title = plain && plain !== "…" ? clip(plain, 115) : "Read the original message";
    const escaped = escapeMarkdown(title);
    const label = escaped.length <= 150 ? escaped : escapeMarkdown(clip(title, 70));
    if (![guild, thread, item.messageId].every((value) => id.test(value))) return label;
    return `[${label}](<https://discord.com/channels/${guild}/${thread}/${item.messageId}>)`;
}

registerPanelSection({
    id: "feedback",
    order: 40,
    async render(submission) {
        const items = feedbackFor(submission);
        if (!items.length) return null;
        const open = listOrder(items).filter((item) => item.state === "open");
        const guild = submission.getGuildHolder().getGuildId();
        const lines = open.slice(0, NAMED).map((item) => {
            const to =
                item.addressedTo === "author" ? "Authors" : id.test(item.addressedTo) ? `<@${item.addressedTo}>` : "Reviewers";
            return `•  ${to}  ·  ${excerpt(item, guild, submission.getId())}`;
        });
        if (open.length > NAMED) lines.push(`+ ${open.length - NAMED} more open`);
        const button = new ButtonBuilder()
            .setCustomId(FeedbackIds.list.write())
            .setLabel(open.length ? `Feedback (${open.length})` : "Feedback")
            .setStyle(ButtonStyle.Secondary);
        return { lines, buttons: [button] };
    },
});
