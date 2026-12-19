/**
 * Who may do what (plans/CREA_LLAMABOT_DEVICE_TESTING_2026-12-17.md §16.2, R4): every role and permission check the
 * bot makes about a person, in one place. The bot's sysadmin (Bot.SysAdmin) passes the admin, moderator, editor and
 * endorser checks in every guild. These were in utils/Util.ts and crea/CreaClient.ts, which re-export them.
 */
import { PermissionFlagsBits, type GuildMember, type Interaction, type Snowflake } from "discord.js";
import { SysAdmin } from "../Bot.js";
import type { GuildHolder } from "../GuildHolder.js";
import { GuildConfigs } from "../config/GuildConfigs.js";
import type { GrantRole } from "../crea/CreaGrant.js";
import { AuthorType } from "../submissions/Author.js";
import type { Submission } from "../submissions/Submission.js";
import { SubmissionConfigs } from "../submissions/SubmissionConfigs.js";

/**
 * Checks if the interaction has admin permissions.
 */
export function isAdmin(interaction: Interaction): boolean {
    if (interaction.user.id === SysAdmin) {
        return true
    }
    if (!interaction.member || !interaction.inGuild()) {
        return false
    }
    if (interaction.memberPermissions.has(PermissionFlagsBits.Administrator)) {
        return true
    }
    return false
}

/**
 * Checks if the interaction has moderator permissions.
 */
export function isModerator(interaction: Interaction): boolean {
    if (interaction.user.id === SysAdmin) {
        return true
    }
    if (!interaction.member || !interaction.inGuild()) {
        return false
    }
    if (interaction.memberPermissions.has(PermissionFlagsBits.ManageMessages)) {
        return true
    }
    return false
}

/**
 * Check if the interaction is from the owner of the thread.
 */
export function isAuthor(interaction: Interaction, submission: Submission): boolean {
    if (!interaction.member || !interaction.inGuild() || !interaction.channel) {
        return false
    }

    if (!interaction.channel.isThread()) {
        return false
    }

    if (interaction.channel.ownerId === interaction.member.user.id) {
        return true
    }

    // Check if the interaction is from the author of the submission
    const authors = submission.getConfigManager().getConfig(SubmissionConfigs.AUTHORS);
    if (authors && authors.length > 0) {
        for (const author of authors) {
            if (author.type === AuthorType.Unknown) continue; // Skip unknown authors
            if (author.dontDisplay) continue; // Skip authors that don't want to be displayed
            if (author.id === interaction.member.user.id) {
                return true;
            }
        }
    }

    return false
}

/**
 * Check if the interaction has an endorser role.
 */
export function isEndorser(interaction: Interaction, guildHolder: GuildHolder): boolean {
    if (interaction.user.id === SysAdmin) {
        return true
    }
    if (!interaction.member || !interaction.inCachedGuild()) {
        return false
    }
    const member = interaction.member;
    const endorseRoleIds = guildHolder.getConfigManager().getConfig(GuildConfigs.ENDORSE_ROLE_IDS);
    if (!endorseRoleIds || endorseRoleIds.length === 0) {
        return false;
    }
    for (const roleId of endorseRoleIds) {
        if (member.roles.cache.has(roleId)) {
            return true;
        }
    }
    return false;
}

/**
 * Check if the interaction has an editor role.
 */
export function isEditor(interaction: Interaction, guildHolder: GuildHolder): boolean {
    if (interaction.user.id === SysAdmin) {
        return true
    }
    if (!interaction.member || !interaction.inCachedGuild()) {
        return false
    }
    return hasEditorRole(interaction.member, guildHolder);
}

export function hasEditorRole(member: GuildMember, holder: GuildHolder): boolean {
    return holder.getConfigManager().getConfig(GuildConfigs.EDITOR_ROLE_IDS).some(role => member.roles.cache.has(role));
}

/** A person writing a staff request in chat. An endorsement or being an author alone is insufficient. */
export function memberIsStaff(member: GuildMember, holder: GuildHolder): boolean {
    return member.id === SysAdmin || member.permissions.has(PermissionFlagsBits.Administrator)
        || member.permissions.has(PermissionFlagsBits.ManageMessages) || hasEditorRole(member, holder);
}


export function canEditSubmission(interaction: Interaction, submission: Submission): boolean {
    if (!interaction.inCachedGuild() || !interaction.member) {
        return false;
    }

    if (isAdmin(interaction) || isModerator(interaction) || isEditor(interaction, submission.getGuildHolder()) || isEndorser(interaction, submission.getGuildHolder())) {
        return true;
    }


    if (isAuthor(interaction, submission)) {
        return true;
    }

    return false;
}

/**
 * canEditSubmission for someone known only as a guild member (a person who posted a message, not one who pressed a
 * button): the same roles and the same authorship. `threadOwnerId` is the submission thread's owner.
 */
export function memberCanEditSubmission(member: GuildMember, submission: Submission, threadOwnerId: Snowflake | null): boolean {
    if (memberIsStaff(member, submission.getGuildHolder())) return true;
    const config = submission.getGuildHolder().getConfigManager();
    const roles = config.getConfig(GuildConfigs.ENDORSE_ROLE_IDS);
    if (roles.some(roleId => member.roles.cache.has(roleId))) return true;
    if (threadOwnerId !== null && member.id === threadOwnerId) return true;
    const authors = submission.getConfigManager().getConfig(SubmissionConfigs.AUTHORS) ?? [];
    return authors.some(author => author.type !== AuthorType.Unknown && !author.dontDisplay && author.id === member.id);
}

export function canPublishSubmission(interaction: Interaction, submission: Submission): boolean {
    if (!interaction.inCachedGuild() || !interaction.member) {
        return false;
    }

    if (isAdmin(interaction) || isModerator(interaction) || isEditor(interaction, submission.getGuildHolder())) {
        return true;
    }

    if (isAuthor(interaction, submission) && isEndorser(interaction, submission.getGuildHolder())) {
        return true;
    }

    const config = submission.getConfigManager();

    if (config.getConfig(SubmissionConfigs.ON_HOLD) || config.getConfig(SubmissionConfigs.IS_LOCKED)) {
        return false;
    }

    if (isAuthor(interaction, submission)) {
        return true;
    }

    return false;
}

export function canSetPrivilegedTags(interaction: Interaction, submission: Submission): boolean {
    if (!interaction.inCachedGuild() || !interaction.member) {
        return false;
    }

    if (isAdmin(interaction) || isModerator(interaction) || isEditor(interaction, submission.getGuildHolder())) {
        return true;
    }

    return false
}

/**
 * Who the person is to this submission, by the bot's existing checks (decision 3): admin > moderator > editor >
 * endorser > author. Anyone else may not test it with the shared budget.
 */
export function creaRole(interaction: Interaction, submission: Submission): GrantRole | null {
    const guildHolder = submission.getGuildHolder();
    if (isAdmin(interaction)) return "admin";
    if (isModerator(interaction)) return "moderator";
    if (isEditor(interaction, guildHolder)) return "editor";
    if (isEndorser(interaction, guildHolder)) return "endorser";
    if (isAuthor(interaction, submission)) return "author";
    return null;
}

/** Who may manage pools and block people from Discord (decision 50): editors, guild admins, the bot's sysadmin. */
export function canManageCrea(interaction: Interaction, guildHolder: GuildHolder): boolean {
    return isAdmin(interaction) || isEditor(interaction, guildHolder);
}
