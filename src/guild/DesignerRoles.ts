import { GuildMember, Snowflake } from "discord.js";
import type { ArchiveEntry } from "../archive/ArchiveEntry.js";
import { GuildConfigs } from "../config/GuildConfigs.js";
import type { GuildHolder } from "../GuildHolder.js";
import { Author, AuthorType, DiscordAuthor } from "../submissions/Author.js";
import type { UserData } from "../support/UserData.js";
import { isDiscordAuthor } from "../utils/AuthorUtils.js";

/**
 * The designer role: members credited (and displayed) as an author of an archived post have it. Each member's user
 * data lists their archived posts, so the role is given with the first post and taken with the last.
 */
export class DesignerRoles {
    constructor(private readonly guildHolder: GuildHolder) { }

    /** Gives a member who joins the role when their user data lists archived posts. */
    public async assignOnJoin(member: GuildMember, userData: UserData) {
        const designerRoleId = this.guildHolder.getConfigManager().getConfig(GuildConfigs.DESIGNER_ROLE_ID);

        if (designerRoleId && userData.archivedPosts && userData.archivedPosts.length > 0) {
            // add role
            const role = member.guild.roles.cache.get(designerRoleId);
            if (role && member.manageable && !member.roles.cache.has(role.id)) {
                await member.roles.add(role, 'User has archived posts').catch(e => {
                    console.error(`Error adding designer role to user ${member.id}:`, e);
                });
            }
        }
    }

    /** Records an entry's change of authors in their user data, and gives or takes the role accordingly. */
    public async updateDesignerRoles(entryId: Snowflake, oldAuthors: Author[], newAuthors: Author[]) {
        const designerRoleId = this.guildHolder.getConfigManager().getConfig(GuildConfigs.DESIGNER_ROLE_ID);
        if (!designerRoleId) {
            return;
        }

        const guild = this.guildHolder.getGuild();
        const userManager = this.guildHolder.getUserManager();

        const oldDesigners = oldAuthors.filter(a => isDiscordAuthor(a) && !a.dontDisplay) as DiscordAuthor[];
        const newDesigners = newAuthors.filter(a => isDiscordAuthor(a) && !a.dontDisplay) as DiscordAuthor[];

        const oldDesignerIds = oldDesigners.map(a => a.id);
        const newDesignerIds = newDesigners.map(a => a.id);

        const oldSet = new Set(oldDesignerIds);
        const newSet = new Set(newDesignerIds);


        const added = newSet.difference(oldSet);
        const removed = oldSet.difference(newSet);

        const idToUsernameMap = new Map<Snowflake, string>();
        oldDesigners.forEach(a => {
            idToUsernameMap.set(a.id, a.username);
        });
        newDesigners.forEach(a => {
            idToUsernameMap.set(a.id, a.username);
        });

        for (const designerId of added) {
            // get userdata for designer
            let userData = await userManager.getOrCreateUserData(designerId, idToUsernameMap.get(designerId) || 'Unknown');
            if (!userData.archivedPosts) {
                userData.archivedPosts = [];
            }
            if (!userData.archivedPosts.includes(entryId)) {
                userData.archivedPosts.push(entryId);
            }

            await userManager.saveUserData(userData);

            const member = await guild.members.fetch(designerId).catch(() => undefined);
            if (!member) {
                continue; // Skip if member not found
            }

            if (!member.roles.cache.has(designerRoleId)) {
                const designerRole = guild.roles.cache.get(designerRoleId);
                if (designerRole) {
                    await member.roles.add(designerRole).catch((_) => {
                        console.error(`[${guild.name}] Error adding designer role to user ${member.user.username}`);
                    });
                } else {
                    console.warn(`Designer role with ID ${designerRoleId} not found in guild ${guild.name}`);
                }
            }
        }

        for (const designerId of removed) {
            // get userdata for designer
            let userData = await userManager.getOrCreateUserData(designerId, idToUsernameMap.get(designerId) || 'Unknown');
            if (!userData.archivedPosts) {
                userData.archivedPosts = [];
            }
            userData.archivedPosts = userData.archivedPosts.filter(id => id !== entryId);

            await userManager.saveUserData(userData);

            const member = await guild.members.fetch(designerId).catch(() => undefined);
            if (!member) {
                continue; // Skip if member not found
            }
            if (member.roles.cache.has(designerRoleId) && userData.archivedPosts.length === 0) {
                const designerRole = guild.roles.cache.get(designerRoleId);
                if (designerRole) {
                    await member.roles.remove(designerRole).catch((_) => {
                        console.error(`[${guild.name}] Error removing designer role from user ${member.user.username}`);
                    });
                } else {
                    console.warn(`Designer role with ID ${designerRoleId} not found in guild ${guild.name}`);
                }
            }
        }
    }

    /** Rebuilds every member's archived-post list from the whole archive, and the role from it (/mwa refreshdesignerroles). */
    public async rebuildDesignerRoles() {
        const guild = this.guildHolder.getGuild();
        const userManager = this.guildHolder.getUserManager();

        const allDesignerIdsToPosts = new Map<Snowflake, Snowflake[]>();
        await this.guildHolder.getRepositoryManager().iterateAllEntries(async (entry: ArchiveEntry) => {
            entry.getData().authors.forEach(author => {
                if (author.type === AuthorType.DiscordInGuild && !author.dontDisplay && author.id) {
                    if (!allDesignerIdsToPosts.has(author.id)) {
                        allDesignerIdsToPosts.set(author.id, []);
                    }
                    allDesignerIdsToPosts.get(author.id)?.push(entry.getData().id);
                }
            });
        });

        // Give user data to all designers
        for (const [designerId, posts] of allDesignerIdsToPosts.entries()) {
            let userData = await userManager.getUserData(designerId);
            if (!userData) {
                const member = await guild.members.fetch(designerId).catch(() => undefined);
                if (!member) {
                    continue; // Skip if member not found
                }
                userData = await userManager.getOrCreateUserData(designerId, member.user.username);
                // save user data
                userData.archivedPosts = posts;
                await userManager.saveUserData(userData);
            }
        }

        // Now update all user data
        const userIDs = await userManager.getAllUserIDs();
        for (const userId of userIDs) {
            const userData = await userManager.getUserData(userId);
            if (!userData) continue;

            // Get the posts for this user
            const posts = allDesignerIdsToPosts.get(userId) || [];
            userData.archivedPosts = posts;

            // Save the updated user data
            await userManager.saveUserData(userData);

            // Update roles if necessary
            const member = await guild.members.fetch(userId).catch(() => undefined);
            if (member) {
                const designerRoleId = this.guildHolder.getConfigManager().getConfig(GuildConfigs.DESIGNER_ROLE_ID);
                if (designerRoleId && member.roles.cache.has(designerRoleId) && posts.length === 0) {
                    const designerRole = guild.roles.cache.get(designerRoleId);
                    if (designerRole) {
                        await member.roles.remove(designerRole).catch((_) => {
                            console.error(`[${guild.name}] Error removing designer role from user ${member.user.username}`);
                        });

                    } else {
                        console.warn(`Designer role with ID ${designerRoleId} not found in guild ${guild.name}`);
                    }
                } else if (designerRoleId && !member.roles.cache.has(designerRoleId) && posts.length > 0) {
                    const designerRole = guild.roles.cache.get(designerRoleId);
                    if (designerRole) {
                        await member.roles.add(designerRole).catch((_) => {
                            console.error(`[${guild.name}] Error adding designer role to user ${member.user.username}`);
                        });
                    } else {
                        console.warn(`Designer role with ID ${designerRoleId} not found in guild ${guild.name}`);
                    }
                }
            }
        }
    }
}
