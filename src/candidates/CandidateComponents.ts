import { ButtonBuilder, ButtonStyle, StringSelectMenuBuilder, type ButtonInteraction, type RepliableInteraction, type StringSelectMenuInteraction } from "discord.js";
import { isFeatureOn } from "../features/Features.js";
import type { GuildHolder } from "../GuildHolder.js";
import type { Button } from "../interface/Button.js";
import type { Menu } from "../interface/Menu.js";
import { answerEphemeral } from "../interaction/Reply.js";
import { withSubmission } from "../interaction/SubmissionGuard.js";
import { canEditSubmission } from "../permissions/Permissions.js";
import type { Submission } from "../submissions/Submission.js";
import { CandidateIds, type CandidateAction, type CandidateReplace, type CandidatesWhere, type UploadChoice } from "./CandidateIds.js";
import { addCandidate, adoptCandidate, compareCandidate, dismissCandidate, redraw, replaceCandidate, showCandidates, showMessageCandidates } from "./CandidatesView.js";
import { currentUpload, leaveUploadOut, uploadButton } from "./UploadPrompt.js";
import { SubmissionConfigs } from "../submissions/SubmissionConfigs.js";
import { escapeDiscordString } from "../utils/StringUtils.js";
import { menuDestination } from "../components/menus/PickerPages.js";

/**
 * The posted-files list's buttons and select (plan §11.6.3; ids in CandidateIds.ts). Each works only where the archive
 * turned `fileCandidates` on, and acting on a file needs canEditSubmission (decision 71: anyone may post one).
 */

const DENIED = "Only the post's authors, endorsers and staff can use posted files.";

/** The submission, when the feature is on and the person may act (`edit`: may edit the post). */
async function guarded(guildHolder: GuildHolder, interaction: RepliableInteraction, edit: boolean): Promise<Submission | null> {
    if (!isFeatureOn(guildHolder, "fileCandidates")) {
        await answerEphemeral(interaction, "Posted files are not turned on for this archive.");
        return null;
    }
    return withSubmission(guildHolder, interaction, edit ? canEditSubmission : null, { denied: DENIED });
}

export class UploadPromptButton implements Button<UploadChoice> {
    readonly customId = CandidateIds.prompt;
    getID() {
        return this.customId.id;
    }
    getBuilder(value: UploadChoice, multiple = false) {
        return uploadButton(value, multiple);
    }
    async execute(holder: GuildHolder, interaction: ButtonInteraction, { messageId, action }: UploadChoice) {
        const submission = await guarded(holder, interaction, true);
        if (!submission) return;
        const expired = "This upload is no longer waiting. You can check More → Posted files.";
        if (!currentUpload(submission, interaction.message, messageId)) return answerEphemeral(interaction, expired);
        if (action === "review") return showMessageCandidates(interaction, submission, messageId);
        if (submission.attachmentsProcessing || submission.imagesProcessing)
            return answerEphemeral(interaction,"A file is still being added. Wait for it to finish before skipping the rest.");
        await interaction.deferUpdate();
        if (!await leaveUploadOut(submission, interaction.message, messageId, interaction.user.id)) {
            await answerEphemeral(interaction, expired);
        }
    }
}

/** The panel's Posted files (n) button. */
export class CandidatesListButton implements Button<void> {
    readonly customId = CandidateIds.list;

    getID(): string {
        return this.customId.id;
    }

    getBuilder(open: number): ButtonBuilder {
        return new ButtonBuilder().setCustomId(this.customId.write()).setLabel(`Posted files (${open})`).setStyle(ButtonStyle.Secondary);
    }

    async execute(guildHolder: GuildHolder, interaction: ButtonInteraction): Promise<void> {
        const submission = await guarded(guildHolder, interaction, false);
        if (submission) await showCandidates(interaction, submission);
    }
}

export class CandidatesPageButton implements Button<CandidatesWhere> {
    readonly customId = CandidateIds.page;

    getID(): string {
        return this.customId.id;
    }

    getBuilder(where: CandidatesWhere, label: string): ButtonBuilder {
        return new ButtonBuilder().setCustomId(this.customId.write(where)).setLabel(label).setStyle(ButtonStyle.Secondary);
    }

    async execute(guildHolder: GuildHolder, interaction: ButtonInteraction, where: CandidatesWhere): Promise<void> {
        const submission = await guarded(guildHolder, interaction, false);
        if (submission) await redraw(interaction, submission, where);
    }
}

export class CandidateReplaceButton implements Button<CandidateReplace> {
    readonly customId = CandidateIds.replace;

    getID(): string {
        return this.customId.id;
    }

    getBuilder(value: CandidateReplace, label: string): ButtonBuilder {
        return new ButtonBuilder().setCustomId(this.customId.write(value)).setLabel(label).setStyle(ButtonStyle.Primary);
    }

    async execute(guildHolder: GuildHolder, interaction: ButtonInteraction, value: CandidateReplace): Promise<void> {
        const submission = await guarded(guildHolder, interaction, true);
        if (submission) await replaceCandidate(interaction, submission, value.where, value.candidateId, value.target);
    }
}

/** Which of the post's files of the kind to replace. */
export class CandidatePickMenu implements Menu<CandidateAction> {
    readonly customId = CandidateIds.pick;

    getID(): string {
        return this.customId.id;
    }

    getBuilder(value: CandidateAction): StringSelectMenuBuilder {
        return new StringSelectMenuBuilder().setCustomId(this.customId.write(value));
    }

    async execute(guildHolder: GuildHolder, interaction: StringSelectMenuInteraction, value: CandidateAction): Promise<void> {
        const submission = await guarded(guildHolder, interaction, true);
        if (!submission) return;
        const candidate = (submission.getConfigManager().getConfig(SubmissionConfigs.CANDIDATES) ?? []).find(found => found.id === value.candidateId);
        const target = interaction.values[0];
        if (!candidate || candidate.state !== "open" || !target) {
            await redraw(interaction, submission, value.where, candidate ? `${escapeDiscordString(candidate.name)} was already ${candidate.state}.` : "That file is no longer listed.");
            return;
        }
        const destination=menuDestination(target);
        if(destination) return replaceCandidate(interaction,submission,value.where,candidate.id,"",destination.page);
        await adoptCandidate(interaction, submission, value.where, candidate, target);
    }
}

export class CandidateAddButton implements Button<CandidateAction> {
    readonly customId = CandidateIds.add;

    getID(): string {
        return this.customId.id;
    }

    getBuilder(value: CandidateAction): ButtonBuilder {
        return new ButtonBuilder().setCustomId(this.customId.write(value)).setLabel("Add").setStyle(ButtonStyle.Secondary);
    }

    async execute(guildHolder: GuildHolder, interaction: ButtonInteraction, value: CandidateAction): Promise<void> {
        const submission = await guarded(guildHolder, interaction, true);
        if (submission) await addCandidate(interaction, submission, value.where, value.candidateId);
    }
}

export class CandidateDismissButton implements Button<CandidateAction> {
    readonly customId = CandidateIds.dismiss;

    getID(): string {
        return this.customId.id;
    }

    getBuilder(value: CandidateAction): ButtonBuilder {
        return new ButtonBuilder().setCustomId(this.customId.write(value)).setLabel("Dismiss").setStyle(ButtonStyle.Secondary);
    }

    async execute(guildHolder: GuildHolder, interaction: ButtonInteraction, value: CandidateAction): Promise<void> {
        const submission = await guarded(guildHolder, interaction, true);
        if (submission) await dismissCandidate(interaction, submission, value.where, value.candidateId);
    }
}

export class CandidateCompareButton implements Button<string> {
    readonly customId = CandidateIds.compare;

    getID(): string {
        return this.customId.id;
    }

    getBuilder(candidateId: string): ButtonBuilder {
        return new ButtonBuilder().setCustomId(this.customId.write(candidateId)).setLabel("Compare").setStyle(ButtonStyle.Secondary);
    }

    async execute(guildHolder: GuildHolder, interaction: ButtonInteraction, candidateId: string): Promise<void> {
        const submission = await guarded(guildHolder, interaction, true);
        if (submission) await compareCandidate(interaction, submission, candidateId);
    }
}

/** Every component of the list, for the routing lists in components/buttons and components/menus. */
export function candidateButtons(): Button[] {
    return [new UploadPromptButton(), new CandidatesListButton(), new CandidatesPageButton(), new CandidateReplaceButton(), new CandidateAddButton(), new CandidateDismissButton(), new CandidateCompareButton()];
}

export function candidateMenus(): Menu[] {
    return [new CandidatePickMenu()];
}
