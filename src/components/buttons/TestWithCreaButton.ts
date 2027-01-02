import { ButtonBuilder, ButtonInteraction, ButtonStyle } from "discord.js";
import { buttons, canIllustrate, page, privateScreen, type Page } from "../../ui/Design.js";
import { GuildHolder } from "../../GuildHolder.js";
import { Button } from "../../interface/Button.js";
import { replyEphemeral } from "../../utils/Util.js";
import { SubmissionConfigs } from "../../submissions/SubmissionConfigs.js";
import { SubmissionStatus } from "../../submissions/SubmissionStatus.js";
import type { Attachment } from "../../submissions/Attachment.js";
import { isAttachmentLitematic, isAttachmentSchematic } from "../../utils/attachments/AttachmentKinds.js";
import { prepareTestingFolder } from "../../crea/TestingFolder.js";
import { GRANT_LIFETIME_S, signGrant } from "../../crea/CreaGrant.js";
import { cachedTestingCredits, creditLine, refreshTestingCredits, testingEnabled } from "../../crea/TestingCredits.js";
import { creaRole, grantLink, sendThreadSnapshot } from "../../crea/CreaClient.js";
import { refreshCreaRecordLater } from "../../crea/CreaRecord.js";
import { isTestingStatus } from "../../submissions/SubmissionRules.js";
import { withSubmission } from "../../interaction/SubmissionGuard.js";
import { CustomIds } from "../CustomIds.js";

/** Long signed URLs belong in a masked link. Discord limits link buttons to 512 characters. */
export function testingPage(url: string, expires: number, balance?: string): Page {
    const compact = url.length <= 512;
    return {
        title: "Test in Crea", tone: "blue", icon: "testing",
        description: "Testing is optional. This shared session is public under your Discord name.",
        footer: balance,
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

    constructor(private readonly prepare = prepareTestingFolder) {}

    getID(): string {
        return this.customId.id;
    }

    getBuilder(): ButtonBuilder {
        return new ButtonBuilder()
            .setCustomId(this.customId.write())
            .setLabel("Test in Crea")
            .setStyle(ButtonStyle.Secondary);
    }

    /** Whether Post tools offers testing: the archive turned the feature on and this bot can sign grants. */
    static shown(guildHolder: GuildHolder): boolean {
        return testingEnabled(guildHolder);
    }

    /** The public shortcut is for reopening a test or starting with a selected simulation input.
     * The private tools also let eligible people start from an empty session. */
    static onChecklist(status: SubmissionStatus, draft: boolean, record: boolean, files: readonly Attachment[] | null): boolean {
        return draft && status !== SubmissionStatus.RETRACTED && isTestingStatus(status) &&
            (record || !!files?.some(file => (file.canDownload || file.path) && (
                isAttachmentLitematic(file) || isAttachmentSchematic(file) || /\.(?:json|crea\.zip)$/i.test(file.name) ||
                file.creaSessions?.length || file.wdl || file.wdls?.length
            )));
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
        if (!isTestingStatus(submission.getConfigManager().getConfig(SubmissionConfigs.STATUS))) {
            await replyEphemeral(interaction, "This submission is closed to testing.");
            return;
        }
        const revision = submission.getRevisionsManager().getCurrentRevision();
        if (!revision) {
            await replyEphemeral(interaction, "This submission has no draft to test yet.");
            return;
        }
        try {
            await this.prepare(submission.getFolderPath());
        } catch {
            console.warn("Could not provision the private Crea test folder for submission", submission.getId());
            await replyEphemeral(interaction, "Crea can’t save this test yet. Please try again or contact the bot administrator.");
            return;
        }
        const name = (interaction.inCachedGuild() ? interaction.member.displayName : null) || interaction.user.displayName || interaction.user.username;
        const cutoff = Date.now();
        const { token, jti } = signGrant({ archive: guildHolder.getGuild().id, submission: submission.getId(), revision: revision.id, user: interaction.user.id, name, role }, key);
        const refresh = refreshTestingCredits(submission);
        const initial = creditLine(cachedTestingCredits(submission));
        const render = (line: string) => page(
            testingPage(grantLink(token), Math.floor(cutoff / 1000) + GRANT_LIFETIME_S, line),
            canIllustrate(interaction.appPermissions)
        );
        await interaction.reply(privateScreen(await render(initial)));
        // The personal link works immediately, even while the balance is still on its way.
        void refresh.then(async (credits) => {
            const line = creditLine(credits);
            if (line && line !== initial) await interaction.editReply(await render(line));
        }).catch(() => console.warn("Could not refresh the private testing balance."));
        // This interaction already carries the guild nickname and picture. Cache only the public
        // Discord CDN path, after answering, so grants stay short and no profile lookup is needed.
        const profile = interaction.inCachedGuild() ? interaction.member : interaction.user;
        const avatar = profile.displayAvatarURL({ extension: "webp", size: 64, forceStatic: true });
        const config = submission.getConfigManager();
        const previous = config.getConfig(SubmissionConfigs.CREA_AVATARS);
        if (previous[interaction.user.id] !== avatar) {
            const entries = Object.entries(previous).filter(([id]) => id !== interaction.user.id).slice(-255);
            config.setConfig(SubmissionConfigs.CREA_AVATARS, { ...Object.fromEntries(entries), [interaction.user.id]: avatar });
            await submission.save();
        }
        const channel = await submission.getSubmissionChannel(true);
        if (channel) sendThreadSnapshot(channel, guildHolder.getGuild().id, submission.getId(), jti, cutoff, key);
        // The panel's Tests button and summary follow what the person does there (M4), read back a few times.
        refreshCreaRecordLater(guildHolder, submission.getId());
    }
}
