import { ButtonBuilder, ButtonStyle } from "discord.js";
import { AgentIds } from "../../agent/AgentIds.js";
import { isFeatureOn } from "../../features/Features.js";
import { registerPanelSection } from "../PanelSections.js";
import { SubmissionConfigs } from "../SubmissionConfigs.js";

/**
 * The panel's pending changes (submissionAgent, decision 68): "Waiting for @alice: AI filled the checklist · …", at
 * most three changes named, and a Pending (n) button that lists them for the presser (src/agent/PendingView.ts). The
 * button is drawn from the agent's ids alone, so loading this section loads none of the components.
 */

/** At most this many changes are named in the panel. */
const NAMED = 3;

registerPanelSection({
    id: "pending",
    order: 20,
    async render(submission) {
        if (!isFeatureOn(submission.getGuildHolder(), "submissionAgent")) return null;
        const pending = submission.getConfigManager().getConfig(SubmissionConfigs.PENDING_CHANGES);
        if (pending.length === 0) return null;
        const byUser = new Map<string, string[]>();
        for (const change of pending.slice(-NAMED).reverse()) {
            byUser.set(change.forUser, [...(byUser.get(change.forUser) ?? []), change.summary.replace(/\s+/g, " ").slice(0, 80)]);
        }
        const lines = [...byUser].map(([userId, summaries]) => `Waiting for <@${userId}>: ${summaries.join(" · ")}`);
        if (pending.length > NAMED) lines.push(`and ${pending.length - NAMED} more waiting`);
        const button = new ButtonBuilder().setCustomId(AgentIds.pendingList.write()).setLabel(`Pending (${pending.length})`).setStyle(ButtonStyle.Primary);
        return { lines, buttons: [button] };
    },
});
