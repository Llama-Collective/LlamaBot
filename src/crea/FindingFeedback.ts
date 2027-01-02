import { MessageFlags, type ButtonInteraction } from "discord.js";
import { markAsFeedback } from "../commands/LlamaBotMenuRules.js";
import type { GuildHolder } from "../GuildHolder.js";
import type { Button } from "../interface/Button.js";
import { withSubmission } from "../interaction/SubmissionGuard.js";
import { answerEphemeral } from "../interaction/Reply.js";
import { isStaff, markBoardDirty } from "../review/BoardMessage.js";
import { SubmissionConfigs as C } from "../submissions/SubmissionConfigs.js";
import { isTestingStatus } from "../submissions/SubmissionRules.js";
import { button } from "../ui/Design.js";
import { activeFailure, feedbackEnabled, findingId, readFindingRecord, recordLink, type CreaFinding } from "./CreaRecord.js";
import { feedbackControl } from "./FindingOverview.js";
import { compareTestFiles } from "./TestedFiles.js";
import { testingEnabled } from "./TestingCredits.js";

const STALE = "This finding is no longer a current failure. Open the testing record to see what changed.";

/** The normal submission queue serializes clicks with edits, retests and
 * feedback corrections. Identifiers alone confer no authority. */
export class FindingFeedbackButton implements Button<string> {
    readonly customId = feedbackControl;
    getID() { return this.customId.id; }
    getBuilder(id: string) { return button(this.customId.write(id), "Add to feedback"); }

    async execute(holder: GuildHolder, interaction: ButtonInteraction, id: string): Promise<void> {
        const message = interaction.message;
        const enabled = () => interaction.guildId === holder.getGuildId() && testingEnabled(holder) &&
            feedbackEnabled(holder) && isStaff(interaction, holder);
        if (!enabled()) {
            await answerEphemeral(interaction, "Only editors and staff can add a test finding to feedback.");
            return;
        }
        const submission = await withSubmission(holder, interaction, null);
        if (!submission) return;
        const cfg = submission.getConfigManager();
        const record = cfg.getConfig(C.CREA_RECORD);
        const ownsMessage = () => message.channelId === submission.getId() && interaction.channelId === submission.getId() &&
            !message.webhookId && message.author.id === interaction.client.user.id &&
            /^[a-f0-9]{24}$/.test(id) && cfg.getConfig(C.CREA_FINDING_NOTICES)[id]?.message === message.id &&
            isTestingStatus(cfg.getConfig(C.STATUS));
        if (!record || !ownsMessage()) {
            await answerEphemeral(interaction, STALE);
            return;
        }
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        const done = async (content: string) => {await interaction.editReply({content, allowedMentions: {parse: []}});};
        const fresh = await readFindingRecord(holder, submission.getId(), id);
        if (!fresh) return done("I couldn’t check this finding with Crea. Try again when it reconnects.");
        const check = [...fresh.recent ?? [], fresh.featured, fresh.latest].find((row): row is CreaFinding => !!row && findingId(fresh, row) === id);
        if (fresh.id !== record.id || !enabled() || !ownsMessage() || !check || !activeFailure(check) ||
            message.embeds[0]?.url !== recordLink(fresh.id, check) ||
            compareTestFiles(check.files, cfg.getConfig(C.ATTACHMENTS))?.some(file => file.changed)) return done(STALE);

        const items = cfg.getConfig(C.FEEDBACK);
        // Do not reopen a dismissed or resolved item on a duplicate delivery.
        if (items.some(item => item.messageId === message.id)) return done("Already on the feedback list. Use Review → Feedback to see its status.");
        const state = markAsFeedback({items, labels: cfg.getConfig(C.MESSAGE_LABELS)}, {
            id: message.id, authorId: interaction.user.id, at: message.createdTimestamp,
            content: "Crea · " + check.observed + " — " + check.tried,
        }, interaction.user.id, Date.now());
        cfg.setConfig(C.FEEDBACK, state.items);
        cfg.setConfig(C.MESSAGE_LABELS, state.labels);
        await submission.save();
        markBoardDirty(holder, Date.now(), "review");
        await done("Added this finding to feedback. The test result is unchanged.");
        await submission.statusUpdated().catch(() => console.warn("Could not refresh the feedback checklist."));
    }
}
