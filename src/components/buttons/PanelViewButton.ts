import { ButtonBuilder, ButtonInteraction, ButtonStyle, MessageFlags } from "discord.js";
import type { GuildHolder } from "../../GuildHolder.js";
import type { Button } from "../../interface/Button.js";
import { RevisionEmbed } from "../../embed/RevisionEmbed.js";
import { answerEphemeral } from "../../interaction/Reply.js";
import { incidentalLook } from "../../submissions/sections/LastLooked.js";
import {editorCatchUp} from "../../review/EditorCatchUp.js";
import {isStaff} from "../../review/BoardMessage.js";
import {card} from "../../ui/Design.js";
import { PanelIds } from "../../submissions/sections/PanelIds.js";
import { panelSubmission, sendEmbeds } from "../../submissions/sections/PanelViews.js";

/** "View post" (plan §11.3 A, flag `panel`): the current draft, privately, without scrolling up the thread. */
export class PanelViewButton implements Button {
    readonly customId = PanelIds.viewButton;

    getID(): string {
        return this.customId.id;
    }

    getBuilder(): ButtonBuilder {
        return new ButtonBuilder().setCustomId(this.customId.write()).setLabel("View post").setStyle(ButtonStyle.Secondary);
    }

    async execute(guildHolder: GuildHolder, interaction: ButtonInteraction): Promise<void> {
        const submission = await panelSubmission(guildHolder, interaction);
        if (!submission) return;

        const current = submission.getRevisionsManager().getCurrentRevision();
        const brief = isStaff(interaction, guildHolder) && editorCatchUp(submission, interaction.user.id);
        const revision = current ? await submission.getRevisionsManager().getRevisionById(current.id) : null;
        if (!revision) {
            await answerEphemeral(interaction, "This submission has no draft yet.");
            return;
        }
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        // The draft's own buttons are left off: they act on the draft's messages in the thread.
        const { embeds } = await RevisionEmbed.render(submission, revision);
        await sendEmbeds(interaction, brief ? [card("Review", "teal", brief.text), ...embeds] : embeds);
        if (brief) await brief.delivered();
        else if (submission.getRevisionsManager().getCurrentRevision()?.id === revision.id) incidentalLook(submission, interaction.user.id);
    }
}
