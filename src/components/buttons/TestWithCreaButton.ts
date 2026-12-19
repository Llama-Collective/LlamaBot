import { ButtonBuilder, ButtonInteraction, ButtonStyle } from "discord.js";
import { buttons, canIllustrate, page, privateScreen, type Page } from "../../ui/Design.js";
import { GuildHolder } from "../../GuildHolder.js";
import { Button } from "../../interface/Button.js";
import { replyEphemeral } from "../../utils/Util.js";
import { SubmissionConfigs } from "../../submissions/SubmissionConfigs.js";
import { SubmissionStatus } from "../../submissions/SubmissionStatus.js";
import { GuildConfigs } from "../../config/GuildConfigs.js";
import { enabledCreaFeatures } from "../../crea/CreaFeatures.js";
import { signGrant } from "../../crea/CreaGrant.js";
import { creaRole, grantLink, sendThreadSnapshot } from "../../crea/CreaClient.js";
import { refreshCreaRecordLater } from "../../crea/CreaRecord.js";
import { withSubmission } from "../../interaction/SubmissionGuard.js";
import { CustomIds } from "../CustomIds.js";

/** Long signed URLs belong in a masked link. Discord limits link buttons to 512 characters. */
export function testingPage(url: string, expires: number): Page {
    const compact = url.length <= 512;
    return {
        title: "Test with Crea", tone: "blue", pose: "testing",
        description: "Open the design in its shared testing session. Your work there is public under your Discord name.",
        sections: [{ label: "Personal link", text: `Only use this link yourself. It expires <t:${expires}:R>.` +
            (compact ? "" : `\n\n**[Open in Crea](<${url}>)**`) }],
        controls: compact ? [buttons(new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel("Open in Crea").setURL(url))] : [],
    };
}

/**
 * "Test with Crea" (plans/CREA_LLAMABOT_DEVICE_TESTING_2026-12-17.md §16.3): a private link that opens this
 * submission in Crea, signed in as the person with no account, on the archive's shared testing budget. Only people
 * involved (authors, endorsers, staff: decision 3) get one. The thread as of now follows in the background.
 */
export class TestWithCreaButton implements Button {
    readonly customId = CustomIds.testWithCreaButton;

    getID(): string {
        return this.customId.id;
    }

    getBuilder(): ButtonBuilder {
        return new ButtonBuilder()
            .setCustomId(this.customId.write())
            .setLabel("Test with Crea")
            .setStyle(ButtonStyle.Secondary);
    }

    /** Whether the panel shows the button: the archive turned the feature on and this bot can sign grants. */
    static shown(guildHolder: GuildHolder): boolean {
        return enabledCreaFeatures(guildHolder.getConfigManager().getConfig(GuildConfigs.CREA_FEATURES)).includes("testWithCrea")
            && guildHolder.getBot().getCreaGrantKey() !== null;
    }

    async execute(guildHolder: GuildHolder, interaction: ButtonInteraction): Promise<void> {
        const submission = await withSubmission(guildHolder, interaction, null);
        if (!submission) return;
        const key = guildHolder.getBot().getCreaGrantKey();
        if (!TestWithCreaButton.shown(guildHolder) || key === null) {
            await replyEphemeral(interaction, "Testing in Crea is not turned on for this archive.");
            return;
        }
        const role = creaRole(interaction, submission);
        if (role === null) {
            await replyEphemeral(interaction, "Only the submission's authors, endorsers and the archive's staff can test it with the shared budget.");
            return;
        }
        if (submission.getConfigManager().getConfig(SubmissionConfigs.STATUS) === SubmissionStatus.REJECTED) {
            await replyEphemeral(interaction, "This submission was rejected, so it takes no new testing.");
            return;
        }
        const revision = submission.getRevisionsManager().getCurrentRevision();
        if (!revision) {
            await replyEphemeral(interaction, "This submission has no draft to test yet.");
            return;
        }
        const name = (interaction.inCachedGuild() ? interaction.member.displayName : null) || interaction.user.displayName || interaction.user.username;
        const cutoff = Date.now();
        const { token, jti } = signGrant({ archive: guildHolder.getGuild().id, submission: submission.getId(), revision: revision.id, user: interaction.user.id, name, role }, key);
        const screen = testingPage(grantLink(token), Math.floor(cutoff / 1000) + 900);
        await interaction.reply(privateScreen(await page(screen, canIllustrate(interaction.appPermissions))));
        const channel = await submission.getSubmissionChannel(true);
        if (channel) sendThreadSnapshot(channel, guildHolder.getGuild().id, submission.getId(), jti, cutoff, key);
        // The panel's Tests button and summary follow what the person does there (M4), read back a few times.
        refreshCreaRecordLater(guildHolder, submission.getId());
    }
}
