import type { GuildMember } from "discord.js";
import type { Submission } from "../submissions/Submission.js";
import { SlashCommandBuilder, ChatInputCommandInteraction, InteractionContextType } from "discord.js";
import { changeDefer } from "../notify/ChangeReplies.js";
import { GuildHolder } from "../GuildHolder.js";
import { Command } from "../interface/Command.js";
import { isDiscordAuthor, isEditor, isEndorser, isModerator, replyEphemeral } from "../utils/Util.js";
import { SubmissionConfigs } from "../submissions/SubmissionConfigs.js";
import { AuthorType } from "../submissions/Author.js";
import { GuildConfigs } from "../config/GuildConfigs.js";
import { withSubmission } from "../interaction/SubmissionGuard.js";

export class EndorseCommand implements Command {
    getID(): string {
        return "endorse";
    }

    getBuilder(_guildHolder: GuildHolder): SlashCommandBuilder {
        const data = new SlashCommandBuilder()
        data.setName(this.getID())
            .setDescription('Endorse a submission')
            .setContexts(InteractionContextType.Guild);
        return data;
    }

    async execute(guildHolder: GuildHolder, interaction: ChatInputCommandInteraction): Promise<void> {
        if (
            !interaction.inCachedGuild()
        ) {
            replyEphemeral(interaction, 'This command can only be used in a forum channel.')
            return;
        }
        
        // Check if user has endorse role
        if (
            !isEndorser(interaction, guildHolder) && !isModerator(interaction) && !isEditor(interaction, guildHolder)
        ) {
            replyEphemeral(interaction, 'You do not have permission to use this command!');
            return;
        }

        const submission = await withSubmission(guildHolder, interaction, null, { notFound: "You can only use this command in a submission channel." });
        if (!submission) return;

        const member = interaction.member;
        const add = !submission.getConfigManager().getConfig(SubmissionConfigs.ENDORSERS).some(e => e.id === member.id);
        await interaction.deferReply(changeDefer(guildHolder));
        const result = await setEndorsement(submission, member, add);
        await interaction.editReply({ content: result.text, allowedMentions: { parse: [] } });
    }
}

/** An explicit add/remove is idempotent if someone retries. Slash /endorse supplies its usual toggle. */
export async function setEndorsement(submission: Submission, member: GuildMember, add: boolean) {
    const config = submission.getConfigManager();
    const endorsements = config.getConfig(SubmissionConfigs.ENDORSERS);
    const existing = endorsements.some(item => item.id === member.id);
    if (existing === add) return { changed: false, text: add ? "Already endorsed." : "You haven’t endorsed this submission." };
    const disallow = submission.getGuildHolder().getConfigManager().getConfig(GuildConfigs.SELF_ENDORSEMENT_DISALLOWED);
    if (add && disallow && config.getConfig(SubmissionConfigs.AUTHORS)?.some(a => isDiscordAuthor(a) && a.id === member.id)) {
        return { changed: false, text: "You cannot endorse your own submission." };
    }
    config.setConfig(SubmissionConfigs.ENDORSERS, add ? [...endorsements, {
        type: AuthorType.DiscordInGuild, id: member.id, username: member.user.username,
        displayName: member.displayName, iconURL: member.user.displayAvatarURL(),
    }] : endorsements.filter(item => item.id !== member.id));
    await submission.statusUpdated();
    return { changed: true, text: `<@${member.id}> has ${add ? "endorsed this submission" : "removed their endorsement"}.` };
}
