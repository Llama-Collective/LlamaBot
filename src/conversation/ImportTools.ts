import { tool, type ToolSet } from "ai";
import { ChannelType, type Message } from "discord.js";
import { z } from "zod";
import { modelText } from "../staff/AgentContext.js";
import { checkRange, importAccess, readGroup, unchanged } from "./ImportHistory.js";
import type { Session } from "./ImportPreview.js";
import type { SourceMessage } from "./ConversationRules.js";

/** During a clarification the model can investigate the selection, but it cannot select new sources or create posts. */
export function importTools(session: Session, message: Message<true>) {
    const { job, origin, range, posts } = session;
    const seen = new Set<number>();
    let reads = 0;
    async function read(work: () => Promise<unknown>) {
        if (++reads > 6) return "Ask the editor which group to focus on.";
        job.checkpoint();
        try {
            await unchanged(message, origin);
            await checkRange(job.holder, message, range);
            job.checkpoint();
            const answer = await work();
            await checkRange(job.holder, message, range);
            job.checkpoint();
            return modelText(JSON.stringify(answer), 5500);
        } catch {
            job.checkpoint();
            return "The selection or permissions changed. Ask for a new preview.";
        }
    }
    const tools: ToolSet = {
        find_groups: tool({
            description:
                "Look beyond the visible preview. Search all selected groups by title or get the next ten starting at a one-based group number.",
            inputSchema: z.object({ first: z.number().int().positive(), title: z.string().max(100).nullable() }),
            execute: ({ first, title }) =>
                read(async () => {
                    const result = [];
                    for (let i = first - 1; i < posts.length && result.length < 10; i++) {
                        const item = posts[i];
                        if (title && !item.title.toLowerCase().includes(title.toLowerCase())) continue;
                        seen.add(i + 1);
                        result.push({
                            group: i + 1,
                            title: item.title,
                            messages: item.rows.length,
                            included: !item.skip,
                            submitted: !!item.receipt,
                        });
                    }
                    return { total: posts.length, results: result };
                }),
        }),
        read_group: tool({
            description:
                "Read up to eight original messages from a group in this import. Use one-based positions. Inspect updates before suggesting a split or merge.",
            inputSchema: z.object({ group: z.number().int().positive(), first: z.number().int().positive() }),
            execute: ({ group, first }) =>
                read(async () => {
                    const item = posts[group - 1];
                    if (!item || first > item.rows.length) return "No messages in this range.";
                    const rows = item.rows.slice(first - 1, first + 7);
                    const found = new Map<string, SourceMessage>();
                    for (const id of new Set(rows.map((row) => row.channel))) {
                        const { source } = await importAccess(job.holder, message, id);
                        if (source.type === ChannelType.GuildForum) return "Choose a source thread.";
                        const subset = { ...item, rows: rows.filter((row) => row.channel === id) };
                        for (const msg of await readGroup(source, message, range, subset, job)) found.set(msg.id, msg);
                    }
                    seen.add(group);
                    return {
                        group,
                        title: item.title,
                        total: item.rows.length,
                        messages: rows.map((ref, index) => {
                            const msg = found.get(ref.id)!;
                            return {
                                position: first + index,
                                text: msg.text.slice(0, 360),
                                files: msg.files.slice(0, 3).map((file) => file.name.slice(0, 60)),
                            };
                        }),
                    };
                }),
        }),
    };
    return { tools, seen };
}
