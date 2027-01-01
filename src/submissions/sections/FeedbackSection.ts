import { ButtonBuilder, ButtonStyle } from "discord.js";
import { FeedbackIds, listOrder, publicFeedback } from "../../agent/FeedbackDisplay.js";
import { feedbackFor } from "../../agent/FeedbackAccess.js";
import { registerPanelSection } from "../PanelSections.js";

const NAMED = 3;
const id = /^\d{15,20}$/;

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
            return `•  ${to}  ·  ${publicFeedback(item, guild, submission.getId(), true)}`;
        });
        if (open.length > NAMED) lines.push(`+ ${open.length - NAMED} more open`);
        const button = new ButtonBuilder()
            .setCustomId(FeedbackIds.list.write())
            .setLabel(open.length ? `Feedback (${open.length})` : "Feedback")
            .setStyle(ButtonStyle.Secondary);
        return { lines, buttons: [button] };
    },
});
