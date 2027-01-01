import { ButtonBuilder, ButtonStyle } from "discord.js";
import { AgentIds } from "../../agent/AgentIds.js";
import { isFeatureOn } from "../../features/Features.js";
import { registerPanelSection } from "../PanelSections.js";
import { pendingChanges } from "../../agent/PendingStore.js";
import { truncateStringWithEllipsis } from "../../utils/StringUtils.js";

/**
 * The public panel shows that a suggestion exists. Only the recipient and reviewers see its contents.
 */

/** At most this many changes are named in the panel. */
const NAMED = 3;

registerPanelSection({
    id: "pending",
    order: 20,
    async render(submission) {
        if (!isFeatureOn(submission.getGuildHolder(), "submissionAgent")) return null;
        const pending = pendingChanges(submission);
        if (pending.length === 0) return null;
        const button = new ButtonBuilder().setCustomId(AgentIds.pendingList.write()).setStyle(ButtonStyle.Secondary);
        if (pending.length === 1 && pending[0].kind === "checklist") {
            const item = pending[0];
            const parts = [
                item.authors && "authors",
                item.archiveChannelId && "channel",
                item.tags && "tags",
                item.imageIds && "images",
                item.attachmentIds && "files",
            ].filter((part): part is string => !!part);
            const choices = new Intl.ListFormat("en").format(parts);
            return { lines: [`Suggested ${choices}. Nothing applied yet.`], buttons: [button.setLabel("Review suggestions")] };
        }
        const byUser = new Map<string, string[]>();
        for (const change of pending.slice(-NAMED).reverse()) {
            byUser.set(change.forUser, [
                ...(byUser.get(change.forUser) ?? []),
                truncateStringWithEllipsis(change.summary.replace(/\s+/g, " "), 80),
            ]);
        }
        const lines = [...byUser].map(([userId, summaries]) => `For <@${userId}>  ·  ${summaries.join(" · ")}`);
        if (pending.length > NAMED) lines.push(`and ${pending.length - NAMED} more waiting`);
        return { lines, buttons: [button.setLabel(`Pending (${pending.length})`)] };
    },
});
