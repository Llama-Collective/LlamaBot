import { currentJob } from "../staff/Jobs.js";
import { ChannelType, PermissionFlagsBits, type GuildMember, type Message, type MessageReaction, type Snowflake } from "discord.js";
import { z } from "zod";
import { GuildConfigs } from "../config/GuildConfigs.js";
import { isFeatureOn } from "../features/Features.js";
import { AuthorType, type Author } from "../submissions/Author.js";
import type { Submission } from "../submissions/Submission.js";
import { SubmissionConfigs } from "../submissions/SubmissionConfigs.js";
import { onSubmissionMessage } from "../submissions/SubmissionHooks.js";
import type { PendingPayload } from "../submissions/SubmissionState.js";
import { getDiscordAuthorsFromIDs } from "../utils/AuthorLookup.js";
import { getAuthorKey, getAuthorName } from "../utils/AuthorUtils.js";
import { runAgent } from "./Agent.js";
import { oneLine, validateTypedRequest, type RequestFacts } from "./AgentRules.js";
import { proposeEdit } from "./EditJob.js";
import { addPending, onFreshSubmission, type PendingHead } from "./PendingStore.js";

/**
 * Typed requests (decision 68, §11.5 "What it could do" 4): "@LlamaBot add Alice as co-author and tag it compact". A
 * typed message cannot get a private answer and the bot never speaks unasked (decision 31), so the bot reacts 👀,
 * reads the request into proposals, stores each as a pending change for the person who typed it, and swaps 👀 for ✅
 * (or removes it when it understood nothing). Nothing is posted. Only someone who may edit the post is read, and every
 * proposal is applied only when they confirm it, through the same checks as the buttons.
 */

const ANSWER = z.object({
    addAuthors: z.array(z.object({
        userId: z.string().nullable().describe("A mentioned user's id, or null."),
        name: z.string().nullable().describe("A person named (not mentioned), exactly as written, or null."),
    })),
    removeAuthors: z.array(z.string()).describe("Keys of current authors to remove, as listed."),
    addTags: z.array(z.string()).describe("Ids of tags to add, from the listed tags."),
    removeTags: z.array(z.string()).describe("Ids of tags to remove, from the listed tags."),
    channelId: z.string().nullable().describe("The id of the archive channel to move to, or null."),
    editInstruction: z.string().nullable().describe("If the request asks to change the post's text, that instruction restated on its own; else null."),
});

const INSTRUCTIONS = `A person working on a submission to a Minecraft technical archive typed a request to the bot (request). Read it into changes: authors to add or remove, tags to add or remove, an archive channel to move to, and a change to the post's text.
Use only ids and keys from the material. Leave out anything the request does not ask for. If it asks for nothing of these, answer with empty lists and nulls.`;

/** The bot is mentioned in the text itself (a reply's ping to the bot does not count). */
function mentionsBot(content: string, botId: Snowflake): boolean {
    return content.includes(`<@${botId}>`) || content.includes(`<@!${botId}>`);
}

/** Whether the member may set privileged tags (the roles canSetPrivilegedTags checks for someone who presses). */
function memberIsStaff(member: GuildMember, submission: Submission, sysAdmin: string): boolean {
    if (member.id === sysAdmin) return true;
    if (member.permissions.has(PermissionFlagsBits.Administrator) || member.permissions.has(PermissionFlagsBits.ManageMessages)) return true;
    return submission.getGuildHolder().getConfigManager().getConfig(GuildConfigs.EDITOR_ROLE_IDS).some(roleId => member.roles.cache.has(roleId));
}

export async function readRequest(submission: Submission, message: Message, botId: Snowflake, privileged: boolean,
    recheck?: (fresh: Submission) => Promise<void>): Promise<number> {
    const text = message.content.replaceAll(`<@!${botId}>`, "").replaceAll(`<@${botId}>`, "").trim();
    if (text.length === 0) return 0;
    const mentioned = [...message.mentions.users.values()].filter(user => user.id !== botId && !user.bot);
    return readInstruction(submission, {
        text, mentioned, actor:message.author.id, message:message.channelId === submission.getId() ? message.id : undefined,
    },privileged,recheck);
}

export type EditInstruction = { text:string; mentioned:{id:string;displayName:string}[]; actor:string; message?:string };

export async function readInstruction(submission:Submission, input:EditInstruction, privileged:boolean,
    recheck?:(fresh:Submission) => Promise<void>):Promise<number> {
    const {text,mentioned} = input;
    const holder = submission.getGuildHolder();
    const config = submission.getConfigManager();
    const authors = config.getConfig(SubmissionConfigs.AUTHORS) ?? [];
    const refs = await holder.getRepositoryManager().getChannelReferences();
    const currentChannelId = config.getConfig(SubmissionConfigs.ARCHIVE_CHANNEL_ID);
    const forum = currentChannelId ? await holder.getGuild().channels.fetch(currentChannelId).catch(() => null) : null;
    const tags = forum && forum.type === ChannelType.GuildForum ? forum.availableTags.map(tag => ({ id: tag.id, name: tag.name, moderated: tag.moderated })) : [];
    const currentTagIds = (config.getConfig(SubmissionConfigs.TAGS) ?? []).map(tag => tag.id);

    const answer = await runAgent({
        holder,
        chargeTo: submission.getId(),
        instructions: INSTRUCTIONS,
        material: {
            request: text.slice(0, 2000),
            mentioned_users: mentioned.map(user => `${user.id}: ${user.displayName}`).join("\n") || "none",
            current_authors: authors.map(author => `${getAuthorKey(author)}: ${getAuthorName(author)}`).join("\n") || "none",
            tags_of_current_channel: tags.filter(tag => privileged || !tag.moderated).map(tag => `${tag.id}: ${tag.name}${currentTagIds.includes(tag.id) ? " (set)" : ""}`).join("\n") || "none",
            archive_channels: refs.map(ref => `${ref.id}: ${ref.name}${ref.id === currentChannelId ? " (current)" : ""}: ${ref.description.replace(/\s+/g, " ").slice(0, 200)}`).join("\n"),
        },
        schema: ANSWER,
        estimate: 6_000,
    });
    if (!answer) return 0;
    const facts: RequestFacts = {
        mentionedIds: mentioned.map(user => user.id),
        text,
        authorKeys: authors.map(getAuthorKey),
        channelIds: refs.map(ref => ref.id),
        currentChannelId,
        tags,
        currentTagIds,
        privileged,
    };
    const picks = validateTypedRequest(answer, facts);
    if (!picks) return 0;

    const proposals: { summary: string; payload: PendingPayload }[] = [];
    if (picks.addAuthorIds.length + picks.addAuthorNames.length + picks.removeAuthorKeys.length > 0) {
        const add: Author[] = [
            ...await getDiscordAuthorsFromIDs(holder, picks.addAuthorIds),
            ...picks.addAuthorNames.map((name): Author => ({ type: AuthorType.Unknown, username: name })),
        ];
        const removedNames = picks.removeAuthorKeys.map(key => {
            const author = authors.find(other => getAuthorKey(other) === key);
            return author ? getAuthorName(author) : key;
        });
        const parts = [add.length ? `add ${add.map(getAuthorName).join(", ")}` : "", removedNames.length ? `remove ${removedNames.join(", ")}` : ""].filter(part => part);
        if (add.length + picks.removeAuthorKeys.length > 0) proposals.push({ summary: `Authors: ${parts.join("; ")}`, payload: { kind: "authors", add, remove: picks.removeAuthorKeys } });
    }
    if (picks.addTagIds.length + picks.removeTagIds.length > 0) {
        const name = (id: string) => tags.find(tag => tag.id === id)?.name ?? id;
        const parts = [picks.addTagIds.length ? `add ${picks.addTagIds.map(name).join(", ")}` : "", picks.removeTagIds.length ? `remove ${picks.removeTagIds.map(name).join(", ")}` : ""].filter(part => part);
        proposals.push({ summary: `Tags: ${parts.join("; ")}`, payload: { kind: "tags", add: picks.addTagIds, remove: picks.removeTagIds } });
    }
    if (picks.channelId) {
        const ref = refs.find(other => other.id === picks.channelId);
        proposals.push({ summary: `Move to ${ref?.name ?? "another channel"}`, payload: { kind: "channel", archiveChannelId: picks.channelId } });
    }
    if (picks.editInstruction) {
        const edit = await proposeEdit(submission, picks.editInstruction, submission.getId());
        if (edit) proposals.push({ summary: `Edit: ${edit.summary}`, payload: { kind: "edit", baseRevisionId: edit.baseRevisionId, records: edit.records, styles: edit.styles, source: "ai-edit" } });
    }
    if (proposals.length === 0) return 0;

    let added = 0;
    await onFreshSubmission(submission, async fresh => {
        await recheck?.(fresh);
        currentJob(holder)?.checkpoint();
        const head: PendingHead = { forUser: input.actor, requestedBy: input.actor, summary: "",
            ...(input.message ? { sourceMessageId: input.message } : {}) };
        for (const { payload, summary } of proposals) {
            if (payload.kind === "edit" && payload.baseRevisionId !== fresh.getRevisionsManager().getCurrentRevision()?.id) continue;
            addPending(fresh, { ...head, summary: oneLine(summary, 16) }, payload);
            added++;
        }
        await fresh.statusUpdated();
    });
    return added;
}

onSubmissionMessage("agent-requests", async (submission, message) => {
    const holder = submission.getGuildHolder();
    if (!isFeatureOn(holder, "submissionAgent")) return;
    const botId = holder.getBot().client.user?.id;
    if (!botId || message.author.bot || !mentionsBot(message.content, botId)) return;
    const member = message.member ?? await holder.getGuild().members.fetch(message.author.id).catch(() => null);
    if (!member) return;
    // Loaded here, not at startup: these modules reach the bot's whole graph, and this module is loaded with GuildHolder.
    const { memberCanEditSubmission } = await import("../permissions/Permissions.js");
    const { SysAdmin } = await import("../Bot.js");
    const ownerId = message.channel.isThread() ? message.channel.ownerId : null;
    if (!memberCanEditSubmission(member, submission, ownerId)) return;
    const seen: MessageReaction | null = await message.react("👀").catch(() => null);
    const privileged = memberIsStaff(member, submission, SysAdmin);
    // The hook runs in the submission's work queue: the model calls run after it, never inside.
    readRequest(submission, message, botId, privileged)
        .catch(error => {
            console.error("A typed request failed:", error);
            return 0;
        })
        .then(async count => {
            await seen?.users.remove(botId).catch(() => null);
            if (count > 0) await message.react("✅").catch(() => null);
        });
});
