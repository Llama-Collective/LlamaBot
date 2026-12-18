import { tool, type ToolSet } from "ai";
import { z } from "zod";
import type { Snowflake } from "discord.js";
import type { GuildHolder } from "../GuildHolder.js";
import { SubmissionConfigs } from "../submissions/SubmissionConfigs.js";
import { postToMarkdown } from "../utils/MarkdownUtils.js";
import { getAuthorName } from "../utils/AuthorUtils.js";
import { base64ToInt8Array, generateQueryEmbeddings } from "../llm/EmbeddingUtils.js";

/**
 * What LlamaBot's agent may look up beyond the submission in front of it (plan §12.2–12.3, decision 26): this archive's
 * posts and its other submissions, and nothing of any other archive (decision 27). Every tool is bound to one guild's
 * holder, so another archive cannot be named. What they return is Discord-written text: the agent reads it as data
 * (the system note in Agent.ts covers tool results too). Each answer is cut short to keep a call bounded.
 */

const MAX_RESULT = 6_000;
const SEARCH_HITS = 8;

function cut(text: string, max = MAX_RESULT): string {
    return text.length > max ? `${text.slice(0, max)}\n… (cut)` : text;
}

/** Embedding search over the archive's posts when the embedding server answers, and a name and code match always. */
export async function searchArchive(holder: GuildHolder, query: string): Promise<string> {
    const repository = holder.getRepositoryManager();
    const index = await holder.getDictionaryManager().getArchiveIndex();
    const hits = new Map<string, string>();
    try {
        const embedded = await generateQueryEmbeddings([query]);
        const vector = embedded.embeddings[0];
        if (vector) {
            for (const result of await repository.getClosest(base64ToInt8Array(vector), SEARCH_HITS)) {
                hits.set(result.identifier, `similarity ${(1 - result.distance).toFixed(2)}`);
            }
        }
    } catch {
        // The embedding server is down: the name match below still answers.
    }
    const words = query.toLowerCase().split(/\W+/).filter(word => word.length > 2);
    for (const entry of index.idToData.values()) {
        if (hits.size >= SEARCH_HITS * 2) break;
        const name = entry.name.toLowerCase();
        if (entry.code.toLowerCase() === query.trim().toLowerCase() || (words.length > 0 && words.every(word => name.includes(word)))) {
            if (!hits.has(entry.code)) hits.set(entry.code, "name match");
        }
    }
    if (hits.size === 0) return "No posts found.";
    const lines: string[] = [];
    for (const [code, how] of hits) {
        const id = index.codeToId.get(code);
        const data = id ? index.idToData.get(id) : undefined;
        lines.push(`${code} · ${data?.name ?? "(unknown)"} · ${how}`);
    }
    return lines.join("\n");
}

/** One archived post: its name, tags, authors, files and text. */
export async function getPost(holder: GuildHolder, code: string): Promise<string> {
    const found = await holder.getRepositoryManager().getEntryByPostCode(code.trim().toUpperCase());
    if (!found) return `No post ${code} in this archive.`;
    const data = found.entry.getData();
    return cut([
        `${data.code}: ${data.name}`,
        `channel: ${found.channelRef.name} (${found.channelRef.category})`,
        `tags: ${data.tags.map(tag => tag.name).join(", ") || "none"}`,
        `authors: ${data.authors.map(getAuthorName).join(", ") || "none"}`,
        `files: ${data.attachments.map(file => file.name).join(", ") || "none"}`,
        `archived: ${new Date(data.archivedAt).toISOString().slice(0, 10)}, updated ${new Date(data.updatedAt).toISOString().slice(0, 10)}`,
        "",
        postToMarkdown(data.records, data.styles),
    ].join("\n"));
}

/** Another submission of this archive: its state, its current draft and the last messages of its thread. */
export async function getSubmission(holder: GuildHolder, id: Snowflake, messages = 30): Promise<string> {
    const submission = /^\d{17,20}$/.test(id) ? await holder.getSubmissionsManager().getSubmission(id) : null;
    if (!submission) return `No submission ${id} in this archive.`;
    const config = submission.getConfigManager();
    const current = submission.getRevisionsManager().getCurrentRevision();
    const revision = current ? await submission.getRevisionsManager().getRevisionById(current.id) : null;
    const lines = [
        `${config.getConfig(SubmissionConfigs.NAME)} (${id}), status ${config.getConfig(SubmissionConfigs.STATUS)}`,
        revision ? postToMarkdown(revision.records, revision.styles) : "(no draft yet)",
    ];
    const thread = await submission.getSubmissionChannel(true).catch(() => null);
    if (thread && messages > 0) {
        const fetched = await thread.messages.fetch({ limit: Math.min(messages, 100) }).catch(() => null);
        const text = fetched ? [...fetched.values()].reverse().filter(message => !message.author.bot && message.content)
            .map(message => `${message.author.displayName}: ${message.content.replace(/\s+/g, " ").slice(0, 400)}`) : [];
        if (text.length > 0) lines.push("", "thread:", ...text);
    }
    return cut(lines.join("\n"));
}

/** The tools for one call, bound to the archive; `except` is the submission the call is about (it is in the material). */
export function readTools(holder: GuildHolder, except?: Snowflake): ToolSet {
    return {
        search_archive: tool({
            description: "Search this archive's published posts by meaning and by name. Returns post codes with names.",
            inputSchema: z.object({ query: z.string().min(2).max(200) }),
            execute: async ({ query }) => searchArchive(holder, query),
        }),
        get_post: tool({
            description: "Read one published post of this archive by its code (for example IS012).",
            inputSchema: z.object({ code: z.string().min(2).max(12) }),
            execute: async ({ code }) => getPost(holder, code),
        }),
        get_submission: tool({
            description: "Read another submission of this archive (pending, rejected or published) by its id: its state, current draft and the last messages of its thread.",
            inputSchema: z.object({ id: z.string().min(17).max(20) }),
            execute: async ({ id }) => id === except ? "That is the submission you are reviewing; it is in the material." : getSubmission(holder, id),
        }),
    };
}
