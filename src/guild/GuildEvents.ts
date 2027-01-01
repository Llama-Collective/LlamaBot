import { explicitlyMentions } from "./ChatStart.js";
import { agentQuestion, recall } from "../staff/AgentContext.js";
import { uploadRemoved } from "../candidates/UploadPrompt.js";
import { personalTopic } from "../preferences/SettingsTools.js";
import { offerStaffTool, staffMention } from "../staff/Assistant.js";
import { memberIsStaff } from "../permissions/Permissions.js";
import { handleImport, importFollowup } from "../conversation/ImportSession.js";
import { wantsImport } from "../conversation/ImportRequests.js";
import { addressed, freshStaff } from "../staff/Access.js";
import { handleJobRequest, jobRequest } from "../staff/JobControls.js";
import { AnyThreadChannel, ChannelType, GuildAuditLogsEntry, GuildChannel, GuildMember, Message, PartialGuildMember, PartialMessage, Role, Snowflake } from "discord.js";
import { markBoardDirty } from "../review/BoardMessage.js";
import { GuildConfigs } from "../config/GuildConfigs.js";
import { isFeatureOn } from "../features/Features.js";
import { guideThreadDeleted, isGuideThread, receiveGuideProposal } from "../guides/GuideForum.js";
import { postGuideDigest } from "../guides/GuideDigest.js";
import { conversationRequest } from "../conversation/ConversationRules.js";
import { forgetConversationThread, handleConversationRequest } from "../conversation/ConversationSubmission.js";
import type { GuildHolder } from "../GuildHolder.js";
import type { AntiNukeManager } from "../support/AntiNukeManager.js";
import type { AntiSpamSystem } from "../support/AntiSpamSystem.js";
import type { AltAccounts } from "./AltAccounts.js";
import type { AutoLookup } from "./AutoLookup.js";
import type { ChatService } from "./ChatService.js";
import type { DesignerRoles } from "./DesignerRoles.js";
import type { ThanksService } from "./ThanksService.js";

/** The services a guild's Discord events are routed to. */
export type GuildEventServices = {
    antiNuke: AntiNukeManager;
    antiSpam: AntiSpamSystem;
    altAccounts: AltAccounts;
    autoLookup: AutoLookup;
    chat: ChatService;
    designerRoles: DesignerRoles;
    thanks: ThanksService;
};

/**
 * Routes a guild's Discord events: messages and threads by where they are (an archive post, a submission thread, the
 * dictionary forum, elsewhere), and member, role and channel events to moderation and roles.
 */
export class GuildEvents {
    constructor(private readonly guildHolder: GuildHolder, private readonly services: GuildEventServices) { }

    private isArchiveChannel(channelId: Snowflake | null | undefined): boolean {
        return !!(channelId && this.guildHolder.getRepositoryManager().getIndexManager().getArchiveChannelIds().includes(channelId));
    }

    private getDictionaryChannelId() {
        return this.guildHolder.getConfigManager().getConfig(GuildConfigs.DICTIONARY_CHANNEL_ID);
    }

    handleAuditLogEntry(entry: GuildAuditLogsEntry) {
        this.services.antiNuke.handleAuditLogEntry(entry).catch(e => console.error('Error handling audit log entry:', e));
    }

    public async handleChannelCreate(channel: GuildChannel) {
        if (channel.isDMBased() || !channel.guild || channel.type !== ChannelType.GuildForum) return;
        await this.guildHolder.updatePostChannelsCache();
    }

    public async handleChannelDelete(channel: GuildChannel) {
        if (channel.isDMBased() || !channel.guild || channel.type !== ChannelType.GuildForum) return;
        await this.guildHolder.updatePostChannelsCache();
    }

    handleRoleDelete(role: Role) {
        this.services.antiNuke.handleRoleDelete(role).catch(e => console.error('Error handling role delete:', e));
    }

    async handleMemberAdd(member: GuildMember) {
        this.services.antiNuke.handleMemberAdd(member).catch(e => console.error('Error handling member add:', e));

        this.services.altAccounts.checkAltAccount(member).catch(e => console.error(`Error checking alt account for user ${member.id}:`, e));

        // check thanks
        const userData = await this.guildHolder.getUserManager().getUserData(member.id);
        if (userData) {
            await this.services.thanks.checkHelper(userData, member).catch(e => {
                console.error(`Error checking helper role for user ${member.id}:`, e);
            });

            // check if designer role should be assigned
            await this.services.designerRoles.assignOnJoin(member, userData);
        }
    }

    handleMemberUpdate(oldMember: GuildMember | PartialGuildMember, newMember: GuildMember) {
        this.services.antiNuke.handleMemberUpdate(oldMember, newMember).catch(e => console.error('Error handling member update:', e));
        if (!isFeatureOn(this.guildHolder, "editorAssignments")) return;
        const roles = this.guildHolder.getConfigManager().getConfig(GuildConfigs.EDITOR_ROLE_IDS);
        if (roles.some(role => oldMember.roles.cache.has(role)) && !roles.some(role => newMember.roles.cache.has(role))) {
            this.checkAssignments(newMember.id);
        }
    }

    handleMemberRemove(member: GuildMember | PartialGuildMember) {
        this.services.antiNuke.handleMemberRemove(member).catch(e => console.error('Error handling member remove:', e));
        if (isFeatureOn(this.guildHolder, "editorAssignments")) this.checkAssignments(member.id);
    }

    private checkAssignments(memberId: Snowflake) {
        this.guildHolder.getEditorRotation().reconcile(memberId).catch(error => console.error("Could not reassign editor work:", error));
    }

    /**
     * Handles a message received in the guild.
     */
    public async handleMessage(message: Message) {
        if (message.author.bot || message.system) return; // skip bot messages

        // A member's opening post is a proposal. Replies are discussion and never create another item.
        if (message.id === message.channelId && message.channel.isThread() && isGuideThread(this.guildHolder, message.channel)) {
            if (!await this.services.antiSpam.handleMessage(message)) await receiveGuideProposal(this.guildHolder, message);
            return;
        }

        let checkedSpam = false;
        const conversations = isFeatureOn(this.guildHolder, "conversationSubmissions");
        const staff = isFeatureOn(this.guildHolder, "staffAssistant");
        if ((staff || conversations) && !message.webhookId && !message.messageSnapshots?.size && message.inGuild()) {
            const body = addressed(message);
            const request = conversations ? conversationRequest(message.content, message.client.user.id, message.guild.members.me?.roles.botRole?.id) : null;
            const guided = conversations && !!body && wantsImport(body,request,message.channelId);
            const question = agentQuestion(message);
            const followup = conversations && importFollowup(this.guildHolder, message, body ?? question);
            const self = staff && question !== null && message.reference?.messageId
                ? recall(this.guildHolder, message.author.id, message.channelId, "my-mention") : undefined;
            const selfReply = !!self?.prompt && self.prompt === message.reference?.messageId;
            // Keep existing import confirmations and an explicit quick submission deterministic.
            // All other direct staff turns can use tools without matching a command pattern.
            if (staff && question !== null && !followup && (!request || guided)) {
                const isStaff=message.member ? memberIsStaff(message.member,this.guildHolder) : !!await freshStaff(this.guildHolder,message.author.id);
                if (isStaff || selfReply || personalTopic(question)) {
                    if (await this.services.antiSpam.handleMessage(message)) return;
                    checkedSpam = true;
                    if (await staffMention(this.guildHolder,message,question,!isStaff || selfReply)) return;
                }
            }
            const jobs = body && jobRequest(body);
            if (jobs) {
                if (checkedSpam || !await this.services.antiSpam.handleMessage(message)) await handleJobRequest(this.guildHolder, message, jobs);
                return;
            }
            if (followup || guided) {
                if (checkedSpam || !await this.services.antiSpam.handleMessage(message)) {
                    await handleImport(this.guildHolder, message, body ?? question ?? "", undefined, request?.title);
                }
                return;
            }
            if (request) {
                if (!checkedSpam && await this.services.antiSpam.handleMessage(message)) return;
                const parent = message.channel.isThread() ? message.channel.parentId : null;
                const managed = !!parent && (parent === this.guildHolder.getSubmissionsChannelId() ||
                    parent === this.getDictionaryChannelId() || this.isArchiveChannel(parent));
                const longer = await handleConversationRequest(this.guildHolder, message, request, managed);
                if (longer) await handleImport(this.guildHolder, message, body ?? "", longer, request.title);
                return;
            }
            if (staff && body !== null && (message.member ? memberIsStaff(message.member, this.guildHolder) : await freshStaff(this.guildHolder, message.author.id))) {
                if (!checkedSpam && await this.services.antiSpam.handleMessage(message)) return;
                checkedSpam = true;
                if (await offerStaffTool(this.guildHolder, message, body)) return;
                const parent = message.channel.isThread() ? message.channel.parentId : null;
                if (parent && (parent === this.guildHolder.getSubmissionsChannelId() || parent === this.getDictionaryChannelId() ||
                    this.isArchiveChannel(parent))) {
                    if (parent === this.guildHolder.getSubmissionsChannelId() &&
                        isFeatureOn(this.guildHolder, "submissionAgent") && /\b(?:edit|add|tag|remove|change|update|rewrite|correct|fix)\b/i.test(body)) {
                        await this.handleSubmissionMessage(message);
                    } else await this.services.chat.handleMessage(message);
                    return;
                }
            }
        }

        // Handle message inside archived post
        if (message.channel.isThread() && this.isArchiveChannel(message.channel.parentId)) {
            this.guildHolder.getRepositoryManager().handlePostOrUpdateMessage(message).catch(e => {
                console.error('Error handling post message:', e);
            });
            return;
        }

        // Handle submissions
        else if (message.channel.isThread() && message.channel.parentId === this.guildHolder.getSubmissionsChannelId()) {
            await this.handleSubmissionMessage(message).catch(e => {
                console.error('Error handling submission message:', e);
                return true;
            });

            // make sure message isn't first message
            if (message.id === message.channel.id) {
                return;
            }

            await this.services.autoLookup.handleMessageReferences(message).catch(e => {
                console.error('Error handling post references:', e);
            });

            await this.services.thanks.handleThanks(message).catch(e => {
                console.error('Error handling thanks message:', e);
            });

            return;
        } else if (message.channel.isThread()) {
            const dictionaryChannelId = this.getDictionaryChannelId();
            if (dictionaryChannelId && message.channel.parentId === dictionaryChannelId) {
                await this.guildHolder.getDictionaryManager().handleDictionaryMessage(message).catch(e => {
                    console.error('Error handling dictionary message:', e);
                });
                return;
            }
        }

        if (!checkedSpam && await this.services.antiSpam.handleMessage(message)) return;

        await this.services.autoLookup.handleMessageReferences(message).catch(e => {
            console.error('Error handling post references:', e);
        });

        await this.services.thanks.handleThanks(message).catch(e => {
            console.error('Error handling thanks message:', e);
        });

        if (explicitlyMentions(message.content, message.client.user.id, message.guild?.members.me?.roles.botRole?.id))
            await this.services.chat.handleMessage(message);
    }

    public async handleMessageUpdate(oldMessage: Message | PartialMessage, newMessage: Message) {
        this.services.antiNuke.handleMessageUpdate(oldMessage, newMessage).catch(e => console.error('Error handling message update:', e));

        if (newMessage.author.bot || newMessage.system) return

        // Handle message inside archived post
        if (newMessage.channel.isThread() && this.isArchiveChannel(newMessage.channel.parentId)) {
            this.guildHolder.getRepositoryManager().handlePostOrUpdateMessage(newMessage).catch(e => {
                console.error('Error handling post message:', e);
            });
        }
    }

    /**
     * Handles a message deletion in the guild.
     */
    // id, channel_id, guild_id
    public async handleMessageDelete(message: Message | PartialMessage) {
        this.services.antiNuke.handleMessageDelete(message).catch(e => console.error('Error handling message delete:', e));

        // Handle message inside archived post
        const channelId = message.channelId;
        const channel = message.channel || await this.guildHolder.getGuild().channels.fetch(channelId).catch(() => null);

        if (channel && channel.isThread() && this.isArchiveChannel(channel.parentId)) {
            this.guildHolder.getRepositoryManager().handlePostMessageDelete(message).catch(e => {
                console.error('Error handling post message:', e);
            });
        } else if (channel?.isThread() && channel.parentId === this.guildHolder.getSubmissionsChannelId() &&
            message.id !== channel.id && !message.author?.bot && isFeatureOn(this.guildHolder, "fileCandidates")) {
            const submission = await this.guildHolder.getSubmissionsManager().getSubmission(channelId);
            if (submission) await submission.run(() => uploadRemoved(submission, channel, message.id));
        }
    }

    /**
     * Handles a thread deletion in the guild.
     */
    // id, guild_id, parent_id, type
    public async handleThreadDelete(thread: AnyThreadChannel) {
        this.services.antiNuke.handleThreadDelete(thread).catch(e => console.error('Error handling thread delete:', e));
        if (await guideThreadDeleted(this.guildHolder, thread)) {
            await postGuideDigest(this.guildHolder, Date.now(), true).catch(() => console.warn("Could not remove a deleted guide link."));
        }

        // Handle message inside archived post
        if (this.isArchiveChannel(thread.parentId)) {
            this.guildHolder.getRepositoryManager().handlePostThreadDelete(thread).catch(e => {
                console.error('Error handling post thread deletion:', e);
            });
        }

        // Handle submission thread deletion
        if (thread.parentId === this.guildHolder.getSubmissionsChannelId()) {
            forgetConversationThread(this.guildHolder, thread.id);
            const submissions = this.guildHolder.getSubmissionsManager();
            const submissionId = thread.id;
            markBoardDirty(this.guildHolder, Date.now(), "review");
            try {
                await submissions.threadDeleted(submissionId);
            } catch (e) {
                console.error('Error handling submission thread deletion:', e);
            } finally {
                markBoardDirty(this.guildHolder, Date.now(), "review");
            }
        }

        const dictionaryChannelId = this.getDictionaryChannelId();
        if (dictionaryChannelId && thread.parentId === dictionaryChannelId) {
            const dictionaryManager = this.guildHolder.getDictionaryManager();
            const entry = await dictionaryManager.getEntry(thread.id);
            if (entry) {
                await dictionaryManager.deleteEntry(entry).catch(e => {
                    console.error('Error handling dictionary thread deletion:', e);
                });
            }
        }
    }

    public async handleThreadUpdate(oldThread: AnyThreadChannel, newThread: AnyThreadChannel) {
        this.services.antiNuke.handleThreadUpdate(oldThread, newThread).catch(e => console.error('Error handling thread update:', e));

        if (this.isArchiveChannel(newThread.parentId)) {
            this.guildHolder.getRepositoryManager().handlePostThreadUpdate(oldThread, newThread).catch(e => {
                console.error('Error handling post thread update:', e);
            });
        } else if (newThread.parentId === this.guildHolder.getSubmissionsChannelId()) {
            const submissionId = newThread.id;
            try {
                const submission = await this.guildHolder.getSubmissionsManager().getSubmission(submissionId);
                if (submission && oldThread.name !== newThread.name) {
                    await submission.run(() => submission.handleThreadUpdate(oldThread, newThread));
                }
            } catch (e) {
                console.error('Error handling submission thread deletion:', e);
            }
        }
    }

    public async handleSubmissionMessage(message: Message): Promise<boolean> {
        const submissionId = message.channel.id
        const { submission, created } = await this.guildHolder.getSubmissionsManager().getOrMakeSubmission(submissionId)
        if (created) {
            submission.run(() => submission.init()).catch(e => {
                console.error('Error initializing submission:', e)
            })
            return false;
        }
        // Thread messages have no reply deadline: each waits for earlier work on the submission to finish.
        return await submission.run(() => submission.handleMessage(message))
    }
}
