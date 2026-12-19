import { PermissionFlagsBits, type GuildMember, type TextThreadChannel } from "discord.js";
import { GuildConfigs } from "../config/GuildConfigs.js";
import type { GuildHolder } from "../GuildHolder.js";
import { BotStateConfigs } from "../features/BotState.js";
import { isFeatureOn } from "../features/Features.js";
import { clearAssignmentLine, currentActionState, tellPerson } from "../notify/DirectNotice.js";
import { assignmentText } from "../notify/StatusNotices.js";
import { assignmentProblem, rankEditors, type EditorCandidate, type EditorRequest } from "../review/AssignmentRules.js";
import { markBoardDirty } from "../review/BoardMessage.js";
import { openSubmissions } from "../review/OpenSubmissions.js";
import type { Submission } from "../submissions/Submission.js";
import { SubmissionConfigs } from "../submissions/SubmissionConfigs.js";
import { submissionContact } from "../submissions/SubmissionContact.js";
import { isOpenStatus } from "../submissions/SubmissionRules.js";
import { SubmissionStatus } from "../submissions/SubmissionStatus.js";
import type { EditorChange } from "../submissions/SubmissionState.js";
import { schedulePanelRedraw } from "../submissions/sections/LastLooked.js";
import { isDiscordAuthor } from "../utils/AuthorUtils.js";
import { WorkQueue } from "../utils/WorkQueue.js";

/** One queue per archive makes a pick and records it before the next submission reads workloads. */
export class EditorRotation {
    private readonly changes = new WorkQueue();

    constructor(private readonly guildHolder: GuildHolder) { }

    /** Every member with an editor role, by id. */
    public async getEditors(): Promise<GuildMember[]> {
        const editorRoles = this.guildHolder.getConfigManager().getConfig(GuildConfigs.EDITOR_ROLE_IDS) || [];
        const editors: GuildMember[] = [];
        for (const roleId of editorRoles) {
            const role = this.guildHolder.getGuild().roles.cache.get(roleId);
            if (role) {
                const membersWithRole = role.members;
                editors.push(...membersWithRole.values());
            }
        }

        // sort by id
        editors.sort((a, b) => a.id.localeCompare(b.id));

        return editors;
    }

    /** The next editor in turn (advancing the rotation), or null when there is none to contact. */
    public async getNextEditorForRotation(): Promise<GuildMember | null> {
        const editors = await this.getEditors();
        if (editors.length === 0) {
            return null;
        }

        // filter out editors who have donotcontact true
        const filteredEditors = [];
        for (const editor of editors) {
            const userData = await this.guildHolder.getUserManager().getUserData(editor.id);
            if (userData && userData.doNotContact) {
                continue;
            }
            filteredEditors.push(editor);
        }

        if (filteredEditors.length === 0) {
            return null;
        }

        const config = this.guildHolder.getConfigManager();
        const editorIdx = config.getConfig(GuildConfigs.EDITOR_ROTATION_INDEX);
        const editor = filteredEditors[editorIdx % filteredEditors.length];
        config.setConfig(GuildConfigs.EDITOR_ROTATION_INDEX, (editorIdx + 1) % filteredEditors.length);
        return editor;
    }

    canReview(submission: Submission, channel: TextThreadChannel, member: GuildMember): boolean {
        if (member.user.bot || member.id === channel.ownerId || member.id === submissionContact(submission, channel.ownerId)) return false;
        const authors = submission.getConfigManager().getConfig(SubmissionConfigs.AUTHORS) ?? [];
        if (authors.some(author => isDiscordAuthor(author) && author.id === member.id)) return false;
        return !!channel.permissionsFor(member)?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.ReadMessageHistory]);
    }

    /** Workload and assignment use the same roster, even with overlapping roles. */
    async roster(): Promise<Map<string, GuildMember>> {
        return new Map((await this.getEditors()).filter(member => !member.user.bot).map(member => [member.id, member]));
    }

    async candidates(submission: Submission, channel: TextThreadChannel): Promise<EditorCandidate[]> {
        const holder = this.guildHolder;
        const counts = new Map<string, number>();
        for (const { id, editor } of await openSubmissions(holder)) {
            if (editor && id !== submission.getId()) counts.set(editor, (counts.get(editor) ?? 0) + 1);
        }
        const config = submission.getConfigManager();
        const subscribers = new Set(await holder.getUserSubscriptionManager().getSubscribersForChannel(config.getConfig(SubmissionConfigs.ARCHIVE_CHANNEL_ID)));
        const state = holder.getBotState();
        const capacity = state.getConfig(BotStateConfigs.EDITOR_CAPACITY);
        const last = state.getConfig(BotStateConfigs.LAST_ASSIGNED);
        const roster = await this.roster();
        const editors: EditorCandidate[] = [];
        for (const [id, member] of roster) {
            if (id === config.getConfig(SubmissionConfigs.ASSIGNED_EDITOR) || !this.canReview(submission, channel, member)) continue;
            const optedOut = await holder.getUserManager().getUserData(id).then(data => data?.doNotContact, () => true);
            if (optedOut) continue;
            editors.push({
                id, name: member.displayName, active: counts.get(id) ?? 0,
                limit: capacity[id] ?? null,
                lastAssigned: last[id] ?? 0, interested: subscribers.has(id),
            });
        }
        return rankEditors(editors);
    }

    /** Called from the submission queue. Background changes are serialized here with claims and handoffs. */
    async change(submission: Submission, request: EditorRequest): Promise<string> {
        const result = await this.changes.run(() => this.apply(submission, request));
        if (typeof result === "string") return result;
        markBoardDirty(this.guildHolder);
        if (result.from) await clearAssignmentLine(submission, result.from);
        const config = submission.getConfigManager();
        if (result.to && result.to !== request.by && config.getConfig(SubmissionConfigs.ASSIGNED_EDITOR) === result.to) {
            const name = config.getConfig(SubmissionConfigs.NAME);
            await tellPerson(submission, result.to, assignmentText(name), currentActionState(submission), "assignment");
        }
        schedulePanelRedraw(submission);
        return result.to ? `Assigned to <@${result.to}>.` : "Returned to the unassigned queue.";
    }

    private async apply(submission: Submission, request: EditorRequest): Promise<EditorChange | string> {
        const holder = this.guildHolder;
        if (!isFeatureOn(holder, "editorAssignments")) return "Editor assignments are turned off.";
        const config = submission.getConfigManager();
        const current = config.getConfig(SubmissionConfigs.ASSIGNED_EDITOR);
        const history = config.getConfig(SubmissionConfigs.EDITOR_HISTORY);
        const problem = assignmentProblem(request, current, history);
        if (problem) return problem;
        const draftChanged = () => {
            if (!("expectedDraft" in request) || request.expectedDraft === undefined) return false;
            const manager = submission.getRevisionsManager();
            return manager.isUpdating || (manager.getCurrentRevision()?.id ?? null) !== request.expectedDraft;
        };
        const stale = "The draft changed. Open Editor or /review queue again.";
        if (draftChanged()) return stale;
        const open = () => isOpenStatus(config.getConfig(SubmissionConfigs.STATUS));
        if (request.action === "closed" ? open() || !current : !open()) return "This submission is no longer open for review.";
        const automatic = holder.getConfigManager().getConfig(GuildConfigs.EDITOR_ROTATION_ENABLED);
        const needsAutomatic = () => holder.getConfigManager().getConfig(GuildConfigs.EDITOR_ROTATION_ENABLED) &&
            config.getConfig(SubmissionConfigs.STATUS) === SubmissionStatus.NEED_ENDORSEMENT && !current && history.at(-1)?.action !== "release";
        if (request.action === "automatic" && !needsAutomatic()) return "No automatic assignment needed.";
        if (request.action === "ineligible" && !current) return "Already unassigned.";
        let next: string | null = null;
        const choose = request.action !== "release" && request.action !== "closed" && (request.action !== "ineligible" || automatic);
        if (choose) {
            const channel = await submission.getSubmissionChannel(true);
            if (!channel) return "The submission thread is unavailable.";
            if (request.action === "claim") {
                // Volunteering for one review bypasses automatic contact preferences, never the role or access checks.
                const member = (await this.roster()).get(request.by);
                if (!member || !this.canReview(submission, channel, member)) return "You cannot claim this review. Check your editor role, authorship and thread access.";
                next = request.by;
            } else {
                const target = request.action === "assign" || request.action === "handoff" ? request.target : undefined;
                const choices = await this.candidates(submission, channel);
                const candidate = target ? choices.find(editor => editor.id === target) : choices[0];
                next = candidate?.id ?? null;
                if (candidate) {
                    const member = (await this.roster()).get(candidate.id);
                    const limit = holder.getBotState().getConfig(BotStateConfigs.EDITOR_CAPACITY)[candidate.id];
                    if (!member || !this.canReview(submission, channel, member) || (limit !== undefined && candidate.active >= limit)) next = null;
                }
                if (!next && request.action !== "ineligible") {
                    return target ? "That person is unavailable or ineligible for this review." : "No other eligible editor has capacity. The assignment is unchanged.";
                }
            }
        }
        if (!isFeatureOn(holder, "editorAssignments") || (request.action !== "closed" && !open())) return "This review is no longer available.";
        // Checking another editor's eligibility may have outlasted the interaction queue's wait limit.
        if (draftChanged()) return stale;
        if (request.action === "automatic" && !needsAutomatic()) return "No automatic assignment needed.";
        if (request.action === "ineligible" && !holder.getConfigManager().getConfig(GuildConfigs.EDITOR_ROTATION_ENABLED)) next = null;
        if (config.getConfig(SubmissionConfigs.ASSIGNED_EDITOR) !== current ||
            config.getConfig(SubmissionConfigs.EDITOR_HISTORY).length !== history.length) return "The assignment changed. Open Editor again.";
        const at = Date.now();
        const note = "note" in request ? request.note?.trim().slice(0, 300) : "";
        const change: EditorChange = { action: request.action, by: request.by, from: current || null, to: next, at, ...(note ? { note } : {}) };
        config.setConfig(SubmissionConfigs.ASSIGNED_EDITOR, next ?? "");
        config.setConfig(SubmissionConfigs.EDITOR_HISTORY, [...history, change]);
        await submission.save();
        if (next) {
            const state = holder.getBotState();
            state.setConfig(BotStateConfigs.LAST_ASSIGNED, { ...state.getConfig(BotStateConfigs.LAST_ASSIGNED), [next]: at });
        }
        return change;
    }

    /** Release work after a departure, role loss or settings change, without contacting people in other guilds. */
    async reconcile(memberId?: string): Promise<void> {
        const holder = this.guildHolder;
        if (!isFeatureOn(holder, "editorAssignments")) return;
        const roles = holder.getConfigManager().getConfig(GuildConfigs.EDITOR_ROLE_IDS);
        for (const { id, editor } of await openSubmissions(holder)) {
            if (!editor || (memberId && editor !== memberId)) continue;
            const member = await holder.getGuild().members.fetch(editor).catch(error => {
                if (error?.code === 10007) return null; // Unknown Member
                throw error;
            });
            const submission = await holder.getSubmissionsManager().getSubmission(id);
            if (!submission) continue;
            const channel = await submission.getSubmissionChannel(true);
            if (!channel || (member && roles.some(role => member.roles.cache.has(role)) && this.canReview(submission, channel, member))) continue;
            await submission.run(async () => {
                if (submission.getConfigManager().getConfig(SubmissionConfigs.ASSIGNED_EDITOR) === editor) {
                    await this.change(submission, { action: "ineligible", by: "bot" });
                }
            });
        }
    }
}
