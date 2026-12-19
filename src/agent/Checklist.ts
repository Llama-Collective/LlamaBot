import { ChannelType, type Snowflake } from "discord.js";
import { z } from "zod";
import { isFeatureOn } from "../features/Features.js";
import { AuthorType, type Author } from "../submissions/Author.js";
import type { Submission } from "../submissions/Submission.js";
import { SubmissionConfigs } from "../submissions/SubmissionConfigs.js";
import { onSubmissionStarted } from "../submissions/SubmissionHooks.js";
import type { PendingPayload } from "../submissions/SubmissionState.js";
import { getDiscordAuthorsFromIDs } from "../utils/AuthorLookup.js";
import { isAttachmentImage } from "../utils/attachments/AttachmentKinds.js";
import { getAttachmentsFromMessage } from "../utils/attachments/AttachmentSources.js";
import { runAgent } from "./Agent.js";
import { validateChecklistPicks, type ChecklistFacts } from "./AgentRules.js";
import { addPending, onFreshSubmission } from "./PendingStore.js";
import { starterZipInfo } from "../candidates/ZipPreview.js";
import { truncateStringWithEllipsis } from "../utils/StringUtils.js";

/**
 * The checklist filled by the agent (decision 78, the agent's first job; §11.5 "What it could do" 1). When a
 * submission starts, the agent reads the starter message (its text, mentions and files) and the archive's channels
 * with their descriptions and tags, and proposes authors, the archive channel, tags, images and attachments. Every pick
 * is checked against what really exists (validateChecklistPicks) and stored as one pending change for the thread's
 * owner, with a reason per part; nothing is set until they confirm it in the panel.
 */

const ANSWER = z.object({
    authors: z.array(z.object({
        userId: z.string().nullable().describe("The Discord user id, for the owner or a mentioned user; null for a named person not on Discord."),
        name: z.string().nullable().describe("For a person named in the text but not mentioned: the name exactly as written; else null."),
        reason: z.string().describe("Why, in a few words."),
    })).describe("Who designed the device. Follow the credit rules in the instructions."),
    channelId: z.string().nullable().describe("The id of the archive channel that fits best, or null if none fits."),
    channelReason: z.string(),
    tagIds: z.array(z.string()).describe("Ids of tags offered by the chosen channel that clearly apply; at most 5."),
    tagsReason: z.string(),
    imageIds: z.array(z.string()).describe("Ids of the starter's images that show the device; at most 5."),
    imagesReason: z.string(),
    attachmentIds: z.array(z.string()).describe("Ids of the starter's other files (schematics, Crea sessions, worlds, videos) that belong to the post."),
    attachmentsReason: z.string(),
});

const INSTRUCTIONS = `You help someone submit a Minecraft technical device to an archive. From their first message (starter_text, its files and the users it mentions) and the archive's channels, propose the checklist: authors, the archive channel, tags, images and attachments.
Use only ids that appear in the material. An inspected ZIP has a detected name and file summary. Include confirmed Crea sessions and world downloads alongside the schematic unless the poster has excluded them. Do not infer a ZIP's contents from its name alone. Pick only tags listed under the chosen channel. Pick a channel only if one clearly fits; leave anything uncertain out. Give a short reason for each part.`;

function line(value: string, max = 300): string {
    return truncateStringWithEllipsis(value.replace(/\s+/g, " ").trim(), max);
}

export function checklistFileLine(
    file: { id: string; name: string; image: boolean; description: string; contentType: string | null | undefined },
    inspected: Record<string, { name: string; summary: string }>
) {
    const zip = inspected[file.id];
    return JSON.stringify({
        id: file.id, name: line(file.name), type: file.image ? "image" : file.contentType,
        description: line(file.description || "", 200),
        ...(zip ? { detectedName: line(zip.name), summary: line(zip.summary, 250) } : {}),
    });
}

async function fillChecklist(submission: Submission): Promise<void> {
    const holder = submission.getGuildHolder();
    const thread = await submission.getSubmissionChannel(true);
    const starter = thread ? await thread.fetchStarterMessage().catch(() => null) : null;
    if (!thread || !starter || !thread.ownerId) return;
    const source = submission.getConfigManager().getConfig(SubmissionConfigs.CONVERSATION);
    const ownerId: Snowflake = source?.requestedBy ?? thread.ownerId;

    const botId = holder.getBot().client.user?.id;
    const mentioned = [...starter.mentions.users.values()].filter(user => user.id !== botId && !user.bot);
    const files = getAttachmentsFromMessage(starter).map(file => ({ id: file.id, name: file.name, image: isAttachmentImage(file), description: file.description, contentType: file.contentType }));

    const refs = await holder.getRepositoryManager().getChannelReferences();
    const guildChannels = await holder.getGuild().channels.fetch().catch(() => null);
    const channels: ChecklistFacts["channels"][number][] = [];
    const channelLines: string[] = [];
    for (const ref of refs) {
        const channel = guildChannels?.get(ref.id);
        const tags = channel && channel.type === ChannelType.GuildForum ? channel.availableTags.map(tag => ({ id: tag.id, name: tag.name, moderated: tag.moderated })) : [];
        channels.push({ id: ref.id, tags });
        const offered = tags.filter(tag => !tag.moderated).map(tag => `${tag.id}=${tag.name}`).join(", ");
        channelLines.push(`${ref.id} | ${line(ref.name, 80)} (${ref.code}, ${line(ref.category, 60)}): ${line(ref.description)} | tags: ${offered || "none"}`);
    }
    if (channels.length === 0 && files.length === 0) return;

    const owner = await holder.getGuild().members.fetch(ownerId).catch(() => null);
    const inspected = await starterZipInfo(submission);
    if (!isFeatureOn(holder, "submissionAgent")) return;
    const answer = await runAgent({
        holder,
        chargeTo: submission.getId(),
        instructions: INSTRUCTIONS + (source
            ? "\nThis is a copied discussion. The poster is the staff organizer. A contributor or uploader is not necessarily a designer. Only suggest a contributor if the text explicitly credits them as a designer. When in doubt leave authors empty for manual confirmation."
            : "\nThe poster is an author unless the text says otherwise."),
        material: {
            thread_title: thread.name,
            starter_text: starter.content.slice(0, 6000),
            poster: `${ownerId}: ${owner?.displayName ?? "the thread's owner"}`,
            mentioned_users: source ? source.contributors.join("\n") : mentioned.map(user => `${user.id}: ${user.displayName}`).join("\n") || "none",
            starter_files: files.map(file => checklistFileLine(file, inspected)).join("\n") || "none",
            archive_channels: channelLines.join("\n"),
        },
        schema: ANSWER,
        estimate: 10_000,
    });
    if (!answer) return;

    if (source) {
        answer.authors = answer.authors.filter(person => person.userId && person.userId !== botId && source.contributors.includes(person.userId));
    }
    const picks = validateChecklistPicks(answer, {
        ownerId,
        mentionedIds: source?.contributors ?? mentioned.map(user => user.id),
        text: starter.content,
        files,
        channels,
    });
    if (!picks) return;
    const authors: Author[] = [
        ...await getDiscordAuthorsFromIDs(holder, picks.authorIds),
        ...picks.authorNames.map((name): Author => ({ type: AuthorType.Unknown, username: name })),
    ];

    await onFreshSubmission(submission, async fresh => {
        const config = fresh.getConfigManager();
        // Parts the person has set meanwhile are theirs: the proposal covers only what is still open.
        const payload: Extract<PendingPayload, { kind: "checklist" }> = { kind: "checklist", reasons: {} };
        const keep = (part: string) => { if (picks.reasons[part]) payload.reasons[part] = picks.reasons[part]; };
        if (authors.length > 0 && config.getConfig(SubmissionConfigs.AUTHORS) === null) { payload.authors = authors; keep("authors"); }
        const channelOpen = !config.getConfig(SubmissionConfigs.ARCHIVE_CHANNEL_ID);
        if (picks.channelId && channelOpen) { payload.archiveChannelId = picks.channelId; keep("channel"); }
        if (picks.tags.length > 0 && channelOpen && config.getConfig(SubmissionConfigs.TAGS) === null) { payload.tags = picks.tags; keep("tags"); }
        if (picks.imageIds.length > 0 && config.getConfig(SubmissionConfigs.IMAGES) === null) { payload.imageIds = picks.imageIds; keep("images"); }
        if (picks.attachmentIds.length > 0 && config.getConfig(SubmissionConfigs.ATTACHMENTS) === null) { payload.attachmentIds = picks.attachmentIds; keep("attachments"); }
        if (!payload.authors && !payload.archiveChannelId && !payload.tags && !payload.imageIds && !payload.attachmentIds) return;
        addPending(fresh, { forUser: ownerId, requestedBy: "agent", summary: "Suggested checklist answers" }, payload);
        config.setConfig(SubmissionConfigs.AGENT, { tokens: 0, ...config.getConfig(SubmissionConfigs.AGENT), checklistAt: Date.now() });
        await fresh.statusUpdated();
    });
}

onSubmissionStarted("agent-checklist", async submission => {
    if (!isFeatureOn(submission.getGuildHolder(), "submissionAgent")) return;
    // The hook runs in the submission's work queue: the model call runs after it, never inside.
    fillChecklist(submission).catch(error => console.error("The AI checklist failed:", error));
});
