import { ButtonBuilder, ButtonStyle } from "discord.js";
import { FeedbackIds, itemLine, listOrder } from "../../agent/FeedbackDisplay.js";
import { feedbackFor } from "../../agent/FeedbackAccess.js";
import { registerPanelSection } from "../PanelSections.js";

/**
 * The panel's feedback section (submissionAgent, decision 72; §11.6.2 "open items with age"): the oldest open items,
 * at most three, and a Feedback (n) button that opens the whole list for correcting (src/agent/FeedbackView.ts).
 * Nothing when the list is empty.
 */

const NAMED = 3;

registerPanelSection({
    id: "feedback",
    order: 40,
    async render(submission) {
        const items = feedbackFor(submission);
        if (items.length === 0) return null;
        const open = listOrder(items).filter(item => item.state === "open");
        const now = Date.now();
        const lines = open.slice(0, NAMED).map(item => `• ${itemLine(item, now)}`);
        if (open.length > NAMED) lines.push(`and ${open.length - NAMED} more open`);
        const button = new ButtonBuilder().setCustomId(FeedbackIds.list.write()).setLabel(`Feedback (${open.length})`).setStyle(ButtonStyle.Secondary);
        return { lines, buttons: [button] };
    },
});
