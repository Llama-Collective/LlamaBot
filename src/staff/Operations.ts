import { applyEdit } from "../agent/ApplyPending.js";
import { RETRACTION_RULE } from "../support/RemovalLimits.js";
import { wordingChange } from "./Wording.js";
import { retireQuietPrompts } from "../candidates/UploadPrompt.js";
import type { ToolInteraction } from "../interaction/ToolInput.js";
import { staffHome } from "./StaffHome.js";
import { canIllustrate, page, type Controls } from "../ui/Design.js";
import { GuildConfigs } from "../config/GuildConfigs.js";
import { escapeMarkdown, MessageFlags, type ButtonInteraction, type GuildMember, type Message } from "discord.js";
import { spendingSummary } from "../agent/AgentBudget.js";
import { getPost, lookupDictionary, searchArchive } from "../agent/ReadTools.js";
import { readInstruction, readRequest, suggestDraftUpdate } from "../agent/TypedRequests.js";
import { poolChange } from "../commands/CreaCommand.js";
import { setEndorsement } from "../commands/EndorseCommand.js";
import { GuideCommand } from "../commands/GuideCommand.js";
import { ReviewCommand } from "../commands/ReviewCommand.js";
import { describeSettings, findConfigSetting } from "../config/Settings.js";
import { sendToCrea } from "../crea/CreaClient.js";
import { refreshTestingCredits } from "../crea/TestingCredits.js";
import { allFeatures, isFeatureOn } from "../features/Features.js";
import type { GuildHolder } from "../GuildHolder.js";
import { readGuides } from "../guides/GuideStore.js";
import { publishFromInteraction } from "../interaction/PublishSubmission.js";
import { hasEditorRole } from "../permissions/Permissions.js";
import { assignmentProblem } from "../review/AssignmentRules.js";
import { SubmissionConfigs as C } from "../submissions/SubmissionConfigs.js";
import {
    clearEndorsements, setReviewHold, isPublished, lockSubmission, rejectSubmission,
    retractSubmission, unlockSubmission,
} from "../submissions/SubmissionModeration.js";
import { SubmissionStatus } from "../submissions/SubmissionStatus.js";
import { splitIntoChunks } from "../utils/StringUtils.js";
import { admin, noPings } from "./Access.js";
import { RequestError, rule, StaffFields, type Task } from "./Actions.js";
import { currentJob } from "./Jobs.js";
import { editorStamp, targetName, type Target } from "./Target.js";
import { updateEvidence } from "./DraftUpdate.js";

export function checkTask(holder: GuildHolder, member: GuildMember, task: Task) {
    const { action } = task;
    const { feature, admin: restricted } = rule(action);
    if (!isFeatureOn(holder, "staffAssistant")) throw new RequestError("The staff assistant is turned off.");
    if (feature && !isFeatureOn(holder, feature)) throw new RequestError(`This archive has ${feature} turned off.`);
    if (restricted && !admin(member)) throw new RequestError("Only a server administrator can use this tool.");
    if (action === "creaReview" && !isFeatureOn(holder, "testWithCrea")) throw new RequestError("Crea testing is turned off.");
    const editor = hasEditorRole(member, holder);
    if (["capacity", "limit", "claim"].includes(action) && !editor) throw new RequestError("This needs a configured editor role.");
    if (["freeze", "unfreeze", "pool", "creaReview", "tidy"].includes(action) && !editor && !admin(member)) throw new RequestError("Only editors and admins can do that.");
    if (["proposals", "mineGuides", "guideLock", "guideUnlock"].includes(action) && !editor && !admin(member)) {
        const role = holder.getConfigManager().getConfig(GuildConfigs.GUIDE_MAINTAINER_ROLE_ID);
        if (!role || !member.roles.cache.has(role)) throw new RequestError("A guide maintainer or editor is required.");
    }
}

/** Bind an automatic suggestion to the actual editor reviewed. Eligibility is checked again by EditorRotation. */
export async function prepareTarget(task: Task, target: Target, member: GuildMember) {
    const { submission, channel, manage } = target;
    const config = submission.getConfigManager();
    const { action } = task;
    if (submission.publishingInProgress || submission.getRevisionsManager().isUpdating) throw new RequestError("Wait for the current save to finish.");
    if (action === "suggest") {
        if (channel.archived || channel.locked || config.getConfig(C.STATUS) === SubmissionStatus.REJECTED)
            throw new RequestError("This submission isn’t open for edits.");
        if (task.wording) await wordingChange(submission, task.wording);
    }
    if (action === "claim" || action === "release" || action === "assign" || action === "handoff") {
        if ((action === "assign" || action === "handoff") && !task.user) {
            const choices = await submission.getGuildHolder().getEditorRotation().candidates(submission, channel);
            if (!choices.length) throw new RequestError("No other eligible editor has capacity.");
            task.user = choices[0].id;
        }
        const problem = assignmentProblem({ action, by: member.id, target: task.user, manage },
            config.getConfig(C.ASSIGNED_EDITOR), config.getConfig(C.EDITOR_HISTORY));
        if (problem) throw new RequestError(problem);
    }
    if (action === "publish" && !submission.isPublishable()) throw new RequestError("This submission isn’t ready to publish. Check its panel.");
    if (action === "retract" && !isPublished(submission)) throw new RequestError("Only a published entry can be retracted.");
    if (action === "reject" && isPublished(submission)) throw new RequestError("This entry is already published.");
    if (action === "retry" && (config.getConfig(C.CONVERSATION) || submission.getRevisionsManager().getCurrentRevision() ||
        config.getConfig(C.STATUS) !== SubmissionStatus.NEW)) throw new RequestError("Retry is for a missing first draft from a submission’s starter message.");
}

export function previewChange(task: Task, target?: Target) {
    const { action } = task;
    const lines:string[] = [];
    if (target) {
        const config = target.submission.getConfigManager();
        lines.push(targetName(target));
        if (action === "suggest" && task.wording) {
            const { before, after } = task.wording;
            return [targetName(target), "**Current**\n" + escapeMarkdown(before), "**Suggested**\n" + escapeMarkdown(after)].join("\n\n");
        }
        if (action === "suggest" && task.draftUpdate) {
            const { instruction, source } = task.draftUpdate;
            return [targetName(target), escapeMarkdown(instruction),
                source && `[Source update](<${target.channel.url}/${source.id}>)`,
                "Review the proposed text before applying it. Files, credits and the published post stay unchanged."].filter(Boolean).join("\n\n");
        }
        const editor = config.getConfig(C.ASSIGNED_EDITOR);
        if (editor) lines.push(`Editor  ·  <@${editor}>`);
        if (task.user) lines.push(`New editor · <@${task.user}>. They may receive a notification.`);
        if (action === "publish") lines.push(task.silent ? "Commit the current draft and post a receipt in its thread." :
            "Commit the current draft, update the public archive and announce it according to the server settings.");
        if (action === "retract") lines.push(`Remove this entry from the archive and retire its Discord post. The discussion and submission remain. ${RETRACTION_RULE}`);
        if (action === "reject") lines.push("This is permanent. The author would need to start a new submission.");
        if (action === "clear") lines.push(`Remove ${config.getConfig(C.ENDORSERS).length} endorsements from this draft.`);
        if (action === "suggest") lines.push("Prepare proposed edits only. Review each change in the submission panel.");
        if (action === "pool") lines.push(`Replace the testing limit adjustment with ${task.value} credits.`);
    }
    if (task.text) lines.push(escapeMarkdown(task.text));
    if (task.on !== undefined) lines.push(`Set to **${task.on ? "on" : "off"}**.`);
    if (action === "limit") lines.push(task.value === -1 ? "Remove my limit." : task.value === 0 ? "Pause my new assignments." : `Accept up to ${task.value} open reviews.`);
    if (action === "mineGuides") lines.push("Read recent evidence and prepare guide proposals using this server’s AI budget.");
    return lines.join("\n");
}

export async function privateText(interaction: ToolInteraction, text: string, components: Controls[] = []) {
    const chunks = splitIntoChunks(text || "No results.", 1950);
    await interaction.editReply({ content: chunks.shift() || "No results.", components, embeds: [], allowedMentions: noPings });
    for (const content of chunks) await interaction.followUp({ content, flags: MessageFlags.Ephemeral, allowedMentions: noPings });
}

export async function archiveOperation(holder: GuildHolder, interaction: ToolInteraction, task: Task) {
    const { action } = task;
    const review = { queue: "queue", brief: "brief", workload: "workload", capacity: "capacity", limit: "capacity",
        digest: "digest", health: "health", scan: "health", tidy: "tidy" };
    const guide = { guide: "show", proposals: "review", guideLock: "lock", guideUnlock: "unlock", mineGuides: "run" };
    if (Object.hasOwn(review, action)) {
        const fields = new StaffFields(review[action as keyof typeof review], task);
        return new ReviewCommand().run(holder, interaction, fields);
    }
    if (Object.hasOwn(guide, action)) {
        const fields = new StaffFields(guide[action as keyof typeof guide], task);
        return new GuideCommand().run(holder, interaction, fields);
    }
    const config = holder.getConfigManager();
    let text: string;
    switch (action) {
        case "help": await interaction.editReply(await page(staffHome(holder), canIllustrate(interaction.appPermissions))); return;
        case "settings": text = describeSettings(config); break;
        case "features": text = "**Enabled in this archive**\n" + allFeatures().filter(f => isFeatureOn(holder, f)).join(", "); break;
        case "charter": text = (await readGuides(holder)).charter || "No charter is set."; break;
        case "budget": {
            const { month, tokens, cap, top } = spendingSummary(holder);
            text = [`**${month} AI usage** · ${tokens} of ${cap} tokens`, ...top.map(([name, used]) => `• ${name} · ${used}`)].join("\n");
            break;
        }
        case "stats": {
            const repo = holder.getRepositoryManager();
            if (task.user) {
                const user = await holder.getGuild().members.fetch({ user: task.user, force: true }).catch(() => null);
                if (!user) throw new RequestError("Choose a member of this server.");
                const { getAuthorFromIdentifier } = await import("../utils/AuthorLookup.js");
                const author = await getAuthorFromIdentifier(holder, user.id);
                const stats = author && await repo.getUserArchiveStats(author);
                if (!stats) throw new RequestError("No statistics were available for this member.");
                text = `<@${user.id}> · ${stats.numSubmissions} submissions · ${stats.numPosts} published · ${stats.numEndorsed} endorsed`;
            } else {
                const stats = await repo.getArchiveStats();
                if (!stats) throw new RequestError("The archive statistics are unavailable.");
                text = `**${holder.getGuild().name}** · ${stats.numSubmissions} submissions · ${stats.numPosts} published`;
            }
            break;
        }
        case "post": text = await getPost(holder, task.text!, ((task.page ?? 1) - 1) * 5936); break;
        case "search": text = await searchArchive(holder, task.text!); break;
        case "define": text = await lookupDictionary(holder, task.text!); break;
        case "rotation": {
            const setting = findConfigSetting("editorrotation")!;
            const result = await setting.set(String(!!task.on), config, {
                fetchChannel: id => holder.getGuild().channels.fetch(id), redeployCommands: () => holder.getBot().redeployCommands(holder),
            });
            if (!result.ok) throw new RequestError(result.problem);
            await config.saveConfigOrThrow();
            text = result.reply;
            break;
        }
        default: throw new RequestError("Ask for staff help to see the available tools.");
    }
    currentJob(holder)?.checkpoint();
    await privateText(interaction, text);
}

export async function saveSuggestions(target: Target, message: Message<true> | undefined, verify: () => Promise<Target>, member: GuildMember, task: Task) {
    const actor = member.id;
    const { draftUpdate, text = "" } = task;
    await prepareTarget(task, target, member);
    const recheck = async (fresh:Target["submission"]) => {
        const current = await verify();
        if (current.submission !== fresh) throw new RequestError("This submission changed. Ask again.");
        await prepareTarget(task, current, member);
        await updateEvidence(current, draftUpdate?.source);
    };
    if (draftUpdate) {
        const evidence = await updateEvidence(target, draftUpdate.source);
        return suggestDraftUpdate(target.submission, {
            actor, text: draftUpdate.instruction, message: draftUpdate.source?.id ??
                (message?.channelId === target.channel.id ? message.id : undefined),
        }, evidence, recheck);
    }
    if (message) return readRequest(target.submission, message, message.client.user.id, true, recheck);
    const guild = target.submission.getGuildHolder().getGuild();
    const mentioned = [];
    for (const match of [...text.matchAll(/<@!?(\d{17,20})>/g)].slice(0,10)) {
        const person = await guild.members.fetch({user:match[1],force:true}).catch(() => null);
        if (person && !person.user.bot) mentioned.push({id:person.id,displayName:person.displayName});
    }
    return readInstruction(target.submission, {actor,text,mentioned}, true, recheck);
}

export async function applyWording(target: Target, member: GuildMember, wording: NonNullable<Task["wording"]>) {
    const { submission } = target;
    const edit = await wordingChange(submission, wording);
    const result = await applyEdit(submission, member.id, edit.base, edit.records, edit.styles, "ai-edit", "reworded a passage");
    if (!result.ok) throw new RequestError(result.message);
    return "Draft updated.";
}

/** Called in the target submission queue after rechecking the preview. */
export async function changeTarget(target: Target, task: Task, interaction: ButtonInteraction, member: GuildMember) {
    const { submission, manage } = target;
    const holder = submission.getGuildHolder();
    const { action, text = "" } = task;
    const c = submission.getConfigManager();
    let changed: boolean;
    switch (action) {
        case "claim": case "assign": case "handoff": case "release":
            return holder.getEditorRotation().change(submission, {
                action, by: member.id, manage, target: task.user, note: task.text, expected: editorStamp(submission),
                expectedDraft: submission.getRevisionsManager().getCurrentRevision()?.id ?? null,
            });
        case "hold": case "unhold": return setReviewHold(submission, member.id, action === "hold", text);
        case "lock": changed = await lockSubmission(submission, text); break;
        case "unlock": changed = await unlockSubmission(submission); break;
        case "clear": changed = await clearEndorsements(submission); break;
        case "reject": changed = await rejectSubmission(submission, text); break;
        case "retract": await retractSubmission(submission, text); changed = true; break;
        case "quiet": case "unquiet":
            c.setConfig(C.QUIET, action === "quiet");
            await submission.save();
            if (action === "quiet") await retireQuietPrompts(submission);
            return action === "quiet" ? "This thread is now quiet." : "This thread now follows the server’s notification settings.";
        case "endorse": case "unendorse": return (await setEndorsement(submission, member, action === "endorse")).text;
        case "publish":
            await publishFromInteraction(submission, interaction, { staffRequest: true, silent: task.silent, details: { message: task.text } });
            return null;
        case "freeze": case "unfreeze": case "pool": {
            const key = holder.getBot().getCreaGrantKey();
            if (!key) throw new RequestError("Crea testing is not configured.");
            const request = poolChange(holder.getGuildId(), submission.getId(), member.id, action, task.value ?? 0, key);
            await sendToCrea(request.message);
            void refreshTestingCredits(submission, true);
            return request.done;
        }
        case "retry":
            await submission.forceLLMExtraction();
            return "The starter message has been drafted again.";
        default: throw new RequestError("This request cannot change a submission.");
    }
    return changed ? `Done. ${rule(action).label}.` : "Nothing changed. Check the current submission status.";
}
