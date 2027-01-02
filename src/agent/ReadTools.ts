import { sessionFileText } from "../crea/SessionAttachment.js";
import { discussionText, modelText } from "../guild/ChatText.js";
import { tool, type ToolSet } from "ai";
import { z } from "zod";
import type { Snowflake } from "discord.js";
import type { GuildHolder } from "../GuildHolder.js";
import { getCommentsFilePath, readCommentsFile } from "../archive/ArchiveComments.js";
import { DictionaryEntryStatus } from "../archive/DictionaryManager.js";
import type { ArchiveIndex, ArchiveIndexEntry } from "../archive/IndexManager.js";
import { rankTermEntries } from "../archive/TermSearch.js";
import { publishedIndex } from "../crea/PublishedIndex.js";
import { isFeatureOn } from "../features/Features.js";
import { readGuides } from "../guides/GuideStore.js";
import { acceptedGuideItems } from "../guides/GuideCheck.js";
import { scopeLabel } from "../guides/GuideTypes.js";
import { base64ToInt8Array, generateQueryEmbeddings, type EmbeddingsSearchResult } from "../llm/EmbeddingUtils.js";
import { SubmissionConfigs } from "../submissions/SubmissionConfigs.js";
import { isOpenStatus, isTestingStatus } from "../submissions/SubmissionRules.js";
import { SubmissionStatus } from "../submissions/SubmissionStatus.js";
import { getAuthorName } from "../utils/AuthorUtils.js";
import { count } from "../ui/Design.js";
import { postToMarkdown } from "../utils/MarkdownUtils.js";
import { feedbackFor } from "./FeedbackAccess.js";
import { publicFeedback } from "./FeedbackDisplay.js";

/**
 * Guild-bound, read-only tools for the submission agent (§12). Every identifier is resolved inside the holder.
 * Return selected public fields, never raw configs, private facts, access links, hidden material or file contents.
 */
const MAX_RESULT = 6_000;
const SEARCH_HITS = 8;
const THREAD_PAGE = 12;
const SNOWFLAKE = /^\d{17,20}$/;
const CODE = /^[a-z][a-z0-9_-]{0,30}\d$/i;

export function textPage(text: string, offset = 0): string {
    if (!Number.isSafeInteger(offset) || offset < 0 || offset > text.length) return "No more text at this offset.";
    const end = Math.min(offset + MAX_RESULT - 64, text.length);
    return text.slice(offset, end) + (end < text.length ? `\n[more: use offset ${end}]` : "");
}

type Similar = (query: string, limit: number) => Promise<EmbeddingsSearchResult[]>;

async function semantic(query: string, limit: number, index: { getClosest(embedding: Int8Array, limit: number): Promise<EmbeddingsSearchResult[]> }) {
    const result = await generateQueryEmbeddings([query], 8_000);
    const vector = result.embeddings[0];
    return vector ? index.getClosest(base64ToInt8Array(vector), limit) : [];
}

function hitLine(id: string, item: ArchiveIndexEntry, how: string): string {
    return [`${item.code} · ${item.name} · published · ${how}`, `submission ${id}`, item.url,
        item.tags?.length && `tags ${item.tags.join(", ")}`, item.authors?.length && `by ${item.authors.join(", ")}`, item.summary]
        .filter(Boolean).join(" · ").replace(/\s+/g, " ").slice(0, 720);
}

/** Rank exact and literal hits ahead of suggestions. Resolve semantic matches through this guild's live post index. */
export function archiveHits(index: ArchiveIndex, query: string, semanticHits: readonly EmbeddingsSearchResult[]): string[] {
    const normalized = query.toLowerCase().trim();
    if (!normalized) return [];
    const hits = new Map<string, string>();
    const direct = index.codeToId.get(normalized.toUpperCase());
    if (direct && index.idToData.has(direct)) hits.set(direct, "code match");
    const words = normalized.split(/\s+/).filter(Boolean);
    const matches = (text: string) => words.every(word => text.toLowerCase().includes(word));
    for (const [id, item] of index.idToData) {
        if (hits.size >= SEARCH_HITS) break;
        if (hits.has(id)) continue;
        if (matches(item.name)) hits.set(id, "name match");
        else if (item.authors?.some(matches)) hits.set(id, "author match");
        else if (item.tags?.some(matches)) hits.set(id, "tag match");
        else if (matches([item.name, ...(item.tags ?? []), ...(item.authors ?? [])].join(" "))) hits.set(id, "combined match");
    }
    for (const result of semanticHits) {
        if (hits.size >= SEARCH_HITS) break;
        const id = index.codeToId.get(result.identifier.toUpperCase());
        if (!id || !index.idToData.has(id) || hits.has(id)) continue;
        hits.set(id, `similarity ${(1 - result.distance).toFixed(2)}`);
    }
    return [...hits].map(([id, how]) => hitLine(id, index.idToData.get(id)!, how));
}

export async function searchArchive(holder: GuildHolder, query: string, similar: Similar = (q, n) => semantic(q, n, holder.getRepositoryManager())): Promise<string> {
    const index = await holder.getDictionaryManager().getArchiveIndex();
    const literal = archiveHits(index, query, []);
    if (literal.length === SEARCH_HITS || index.codeToId.has(query.trim().toUpperCase())) return literal.join("\n") || "No posts found.";
    const hits = await similar(query, SEARCH_HITS).catch(() => []);
    return archiveHits(index, query, hits).join("\n") || "No posts found.";
}

/** The term index can briefly lag a moderation decision. Recheck approval on the entry before returning its definition. */
export async function lookupDictionary(holder: GuildHolder, query: string, similar: Similar = (q, n) => semantic(q, n, holder.getDictionaryManager())): Promise<string> {
    const manager = holder.getDictionaryManager();
    const approved = await manager.getBasicDictionaryIndex();
    const known = new Set(approved.map(entry => entry.id));
    const ranked = rankTermEntries(approved, query);
    const ids = new Set(ranked.slice(0, 5).map(match => match.term.id));
    if (approved.length && ids.size < 5 && ranked[0]?.score !== 100) {
        for (const hit of await similar(query, 5).catch(() => [])) {
            if (known.has(hit.identifier)) ids.add(hit.identifier);
        }
    }
    const results: string[] = [];
    for (const id of ids) {
        if (results.length >= 5 || !SNOWFLAKE.test(id)) continue;
        const entry = await manager.getEntry(id);
        if (!entry || entry.id !== id || entry.status !== DictionaryEntryStatus.APPROVED) continue;
        results.push(`${entry.terms.join(" / ")} · ${entry.statusURL || entry.threadURL}\n${entry.definition}`.slice(0, 1100));
    }
    return results.join("\n\n") || "No approved definition found.";
}

export async function getPost(holder: GuildHolder, code: string, offset = 0): Promise<string> {
    const name = code.trim().toUpperCase();
    const found = CODE.test(name) && await holder.getRepositoryManager().getEntryByPostCode(name);
    if (!found) return "No such post in this archive.";
    const data = found.entry.getData();
    const comments = await readCommentsFile(getCommentsFilePath(found.entry.getFolderPath())).catch(() => null);
    const lines = [
        `${data.code} · ${data.name} · published · submission ${data.id}`, data.post?.threadURL,
        `channel: ${found.channelRef.name} (${found.channelRef.code}, ${found.channelRef.category})`,
        `tags: ${data.tags.map(tag => tag.name).join(", ") || "none"}`,
        `authors: ${data.authors.filter(author => !author.dontDisplay).map(getAuthorName).join(", ") || "none"}`,
        `files: ${data.attachments.map(file => file.creaSessions?.length ? `${file.name} · ${sessionFileText(file)}` : file.name).join(", ") || "none"}`,
        `images: ${data.images.map(image => image.alt || image.name).join(", ") || "none"}`,
        `links: ${data.relations?.map(link => `${link.kind} ${link.code}`).join(", ") || "none"}`,
        Number.isFinite(data.updatedAt) && `updated ${new Date(data.updatedAt).toISOString().slice(0, 10)}`,
        postToMarkdown(data.records, data.styles),
        ...(comments ?? []).map(comment => `comment ${comment.id}: ${comment.content}`),
    ];
    return textPage(lines.filter(Boolean).join("\n"), offset);
}

async function withinArchive(holder: GuildHolder, id: Snowflake) {
    if (!SNOWFLAKE.test(id)) return null;
    const submission = await holder.getSubmissionsManager().getSubmission(id);
    if (!submission || submission.getId() !== id || submission.getGuildHolder() !== holder) return null;
    return submission;
}

/** Only the current draft is available, even on archives with old revision files. */
export async function getSubmission(holder: GuildHolder, id: Snowflake, offset = 0): Promise<string> {
    const submission = await withinArchive(holder, id);
    if (!submission) return "No such submission in this archive.";
    const config = submission.getConfigManager();
    const revisions = submission.getRevisionsManager();
    const current = revisions.getCurrentRevision();
    const revision = current && await revisions.getRevisionById(current.id);
    const lines = [
        `${config.getConfig(SubmissionConfigs.NAME)} · ${config.getConfig(SubmissionConfigs.STATUS)} · https://discord.com/channels/${holder.getGuildId()}/${id}`,
        revision ? postToMarkdown(revision.records, revision.styles) : "(no draft yet)",
    ];
    return textPage(lines.join("\n"), offset);
}

/** Read only pending submission discussions, without opening an archived thread or requesting another channel. */
export async function getThread(holder: GuildHolder, id: Snowflake, before?: string | null): Promise<string> {
    const submission = await withinArchive(holder, id);
    if (!submission || !isOpenStatus(submission.getConfigManager().getConfig(SubmissionConfigs.STATUS))) return "No pending discussion in this archive.";
    if (before != null && !SNOWFLAKE.test(before)) return "Invalid message cursor.";
    const thread = await submission.getSubmissionChannel(true).catch(() => null);
    if (!thread || thread.id !== id || thread.guildId !== holder.getGuildId() || thread.parentId !== holder.getSubmissionsChannelId()) return "No discussion available.";
    const fetched = await thread.messages.fetch({ limit: THREAD_PAGE, cache: false, ...(before ? { before } : {}) });
    const messages = [...fetched.values()].reverse();
    const lines: string[] = [];
    for (const message of messages) {
        const content = discussionText(message);
        if (content) lines.push(`[${message.id}] ${modelText(message.author.displayName, 64)}: ${content.replace(/\s+/g, " ").slice(0, 390)}`);
    }
    if (messages.length === THREAD_PAGE) lines.push(`[older: use before ${messages[0].id}]`);
    return lines.join("\n") || "No more messages.";
}

/** Visible observations only. Never send the unlisted link, chat body or grant to an agent. */
export async function getTestingRecord(holder: GuildHolder, id: Snowflake, offset = 0): Promise<string> {
    const submission = await withinArchive(holder, id);
    if (!submission) return "No such submission in this archive.";
    const config = submission.getConfigManager();
    const accepted = config.getConfig(SubmissionConfigs.STATUS) === SubmissionStatus.ACCEPTED;
    const post = accepted && await holder.getRepositoryManager().findEntryBySubmissionId(id);
    const record = post && post.entry.getData().id === id && await publishedIndex(holder.getGuildId(), post.entry);
    const summary = config.getConfig(SubmissionConfigs.CREA_RECORD);
    const lines: string[] = [];
    const { findingAppearance, primaryFinding, readCreaRecord } = await import("../crea/CreaRecord.js");
    const active = isTestingStatus(config.getConfig(SubmissionConfigs.STATUS));
    const fresh = active && (summary || Object.keys(config.getConfig(SubmissionConfigs.CREA_AVATARS)).length)
        ? await readCreaRecord(holder, id) : null;
    const stats = fresh ?? summary;
    if (stats) {
        const activity = [count(stats.people, "participant"), count(stats.conversations, "discussion")];
        if (stats.timelines !== undefined) activity.push(count(stats.timelines, "saved timeline"));
        lines.push(`Shared Crea test${fresh ? "" : " (last sync)"}: ${activity.join(", ")}. Activity and uploaded files prove no outcome.`);
        const {currentCounts, outcomeLine, coverageLine} = await import("../crea/FindingOverview.js");
        const counts = currentCounts(stats, config.getConfig(SubmissionConfigs.ATTACHMENTS));
        if (counts) lines.push([outcomeLine(counts), coverageLine(counts)].filter(Boolean).join(" · "));
        const check = fresh && primaryFinding(fresh);
        const { compareTestFiles, testFileDetail } = await import("../crea/TestedFiles.js");
        const files = testFileDetail(compareTestFiles(check ? check.files : stats.files, config.getConfig(SubmissionConfigs.ATTACHMENTS)));
        if (files) {
            if (files.outdated) lines.push("Potentially outdated. Retest against the current files before relying on this result.");
            lines.push(`${files.label}: ${files.text}`);
        }
        if (check) {
            const current = check.revision && check.revision === submission.getRevisionsManager().getCurrentRevision()?.id;
            const context = files?.outdated ? "earlier files, retest" : current ? "current draft" : "earlier draft, recheck";
            lines.push(`Crea assistant, ${context} (untrusted observations):`,
                `Result: ${findingAppearance(check.outcome).label}`, `Tried: ${check.tried}`, `Observed: ${check.observed}`);
        } else if (!counts || !outcomeLine(counts)) lines.push("Test outcomes unknown.");
    }
    if (record) {
        lines.push(`Published Crea copy, exported ${record.exported}. Labels and previews alone do not prove a test passed.`);
        for (const row of record.timelines) lines.push(`timeline ${row.branch}: ${row.name ?? "(untitled)"}${row.preview ? " " + JSON.stringify(row.preview) : ""}`);
        for (const title of record.conversations) lines.push(`session discussion: ${title}`);
    } else if (!stats) lines.push(accepted ? "No published Crea timelines available." : "No shared testing record available.");
    for (const item of feedbackFor(submission).filter(item => item.state !== "dismissed")) {
        lines.push(`feedback ${item.id} (${item.state}): ${publicFeedback(item, holder.getGuildId(), id)}${item.resolution?.revisionId ? ` (resolved in ${item.resolution.revisionId})` : ""}`);
    }
    return textPage(lines.join("\n"), offset);
}

export async function getGuide(holder: GuildHolder, code?: string, offset = 0): Promise<string> {
    if (!isFeatureOn(holder, "testingGuides")) return "Testing guides are off.";
    const files = await readGuides(holder);
    const items = acceptedGuideItems(files.items, code);
    const lines = items.map(item => `[${item.id}] ${scopeLabel(item.scope)} · ${item.kind} (${item.strength}, ${item.scope.tags?.join(", ") || "all tags"}, ${item.scope.version || "any version"}): ${item.text}`);
    return textPage(lines.join("\n") || (code ? "No accepted guide items for that category." : "No accepted guide items yet."), offset);
}

const ID = z.string().min(17).max(20);
const OFFSET = z.number().int().nonnegative().describe("Start at 0. Continue at the returned offset for more text.");
const SELF = "That is the submission you are reviewing. It is in the material.";

/** No tool takes an archive id, filesystem path, arbitrary URL or channel id. */
export function readTools(holder: GuildHolder, except?: Snowflake): ToolSet {
    return {
        search_archive: tool({
            description: "Find published posts in this archive by name, author, tag, code or meaning. Use their codes as citations.",
            inputSchema: z.object({ query: z.string().min(2).max(200) }),
            execute: async ({ query }) => searchArchive(holder, query),
        }),
        get_post: tool({
            description: "Read a published post by code (such as IS012), including metadata, comments and its submission id.",
            inputSchema: z.object({ code: z.string().min(2).max(32), offset: OFFSET }),
            execute: async ({ code, offset }) => getPost(holder, code, offset),
        }),
        lookup_dictionary: tool({
            description: "Find approved definitions and citation links in this archive by term or meaning.",
            inputSchema: z.object({ query: z.string().min(1).max(200) }),
            execute: async ({ query }) => lookupDictionary(holder, query),
        }),
        get_submission: tool({
            description: "Read the status and draft of another submission in this archive, including rejected submissions.",
            inputSchema: z.object({ id: ID, offset: OFFSET }),
            execute: async ({ id, offset }) => id === except ? SELF : getSubmission(holder, id, offset),
        }),
        get_thread: tool({
            description: "Read a page of another pending submission's discussion. Start with before=null.",
            inputSchema: z.object({ id: ID, before: ID.nullable() }),
            execute: async ({ id, before }) => id === except ? SELF : getThread(holder, id, before),
        }),
        get_crea_record: tool({
            description: "Read Crea simulator findings, published timelines and feedback. A visit proves no outcome.",
            inputSchema: z.object({ id: ID, offset: OFFSET }),
            execute: async ({ id, offset }) => id === except ? SELF : getTestingRecord(holder, id, offset),
        }),
        ...(isFeatureOn(holder, "testingGuides") ? { get_guide: tool({
            description: "Read accepted server-wide and category-specific tests for an archive channel code. Use * for server-wide only. Cite the item id.",
            inputSchema: z.object({ code: z.string().min(1).max(32), offset: OFFSET }),
            execute: async ({ code, offset }) => getGuide(holder, code, offset),
        }) } : {}),
    };
}
