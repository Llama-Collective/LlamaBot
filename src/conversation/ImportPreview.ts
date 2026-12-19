import { ActionRowBuilder, ButtonBuilder, ButtonStyle, escapeMarkdown } from "discord.js";
import { one } from "../components/CustomIds.js";
import { BotStateConfigs } from "../features/BotState.js";
import { noPings } from "../staff/Access.js";
import type { Job } from "../staff/Jobs.js";
import type { CommandStamp, ImportRange } from "./ImportHistory.js";
import { PER_PAGE, receiptKey, type Grouping, type ProposedPost, type Scanned } from "./ImportPlan.js";

type Layout = { posts: ProposedPost[]; grouping: Grouping; page: number };
export type Session = Layout & {
    job: Job; origin: CommandStamp; range: ImportRange; scanned: Scanned[];
    prompt: string; version: number; undo?: Layout; question?: string;
    created: number; reused: number; busy: boolean; override?: string;
};

export const importControl = one("staff-import");
export function importButton(id: string, label: string, style: ButtonStyle = ButtonStyle.Secondary) {
    return new ButtonBuilder().setCustomId(importControl.write(id)).setLabel(label).setStyle(style);
}

export const pageCount = (session: Session) => Math.max(1, Math.ceil(session.posts.length / PER_PAGE));
export const currentPage = (session: Session) => session.posts.slice(session.page * PER_PAGE, (session.page + 1) * PER_PAGE);
export const available = (post: ProposedPost) => !post.skip && !post.receipt;

const modes: Record<Grouping, string> = {
    auto: "automatic groups", message: "one per message", heading: "title headings",
    together: "combined selection", thread: "one per thread", device: "design files", gap: "30-minute gaps",
};

export const guidance = "Reply with “one per title”, “one per message”, “one per file”, “combine everything”, “merge 1 2”, “split 3 at 2”, “rename 1 Sorter”, “skip 4”, “only 2-5”, “undo” or “help”.";
export const help = "Reply to my latest preview. Change the source with a channel mention, two message links, “from the beginning”, “include bot posts” or “rescan”. Group by thread, title, message, file or time gap. “split 3” separates every message. “include 4” restores a skipped group. Try “only titles containing hopper”, “page 2”, “create 3-5”, “create page”, “create all” or “cancel”.";
export const summary = (session: Session) => `${session.created} created · ${session.reused} reused`;

/** Five links per page, without claims of approval or credit. The interaction token changes on every new plan. */
export function preview(session: Session, notice = "", ended = false) {
    const { job, posts, page, range, grouping } = session;
    const pages = pageCount(session), visible = currentPage(session);
    const ready = posts.filter(available).length;
    const count = session.scanned.reduce((sum, item) => sum + item.rows.length, 0);
    const guild = job.holder.getGuildId();
    const prior = job.holder.getBotState().getConfig(BotStateConfigs.CONVERSATION_THREADS);
    const location = range.picks ? `${range.picks.length} selected sources` : `<#${range.source}>`;
    const lines = [
        `**${ended ? "Import finished" : "Import preview"} · ${job.id}**  ${location} · ${count} ${count === 1 ? "message" : "messages"} · ${posts.length} ${posts.length === 1 ? "group" : "groups"} · ${ready} ready`,
        `${modes[grouping]}${range.includeRelays ? " · bot posts included" : ""} · ${summary(session)} · page ${page + 1}/${pages}`,
    ];
    if (notice) lines.push(notice.slice(0, 450));
    for (const [i, group] of visible.entries()) {
        const first = group.rows[0];
        const files = group.rows.reduce((sum, ref) => sum + ref.files, 0);
        const link = `https://discord.com/channels/${guild}/${first.channel}/${first.id}`;
        const state = group.receipt ? ` · <#${group.receipt}>` : group.skip ? " · skipped" : prior[receiptKey(group)] ? " · check existing" : "";
        const title = escapeMarkdown(group.title.replace(/[\[\]<>]/g, "")).slice(0, 64);
        lines.push(`[${page * PER_PAGE + i + 1}](<${link}>) **${title}** · ${group.rows.length} msg · ${files} files${state}`);
    }
    const components: ActionRowBuilder<ButtonBuilder>[] = [];
    if (!ended) {
        const action = (name: string, title: string, style?: ButtonStyle) => importButton(`${job.id}:${session.version}:${name}`, title, style);
        const row = new ActionRowBuilder<ButtonBuilder>();
        if (page > 0) row.addComponents(action("prev", "Previous"));
        if (page + 1 < pages) row.addComponents(action("next", "Next"));
        const n = visible.filter(available).length;
        if (n) row.addComponents(action("create", `Create ${n} on this page`, ButtonStyle.Primary));
        row.addComponents(action("cancel", "Cancel import", ButtonStyle.Danger));
        components.push(row);
        if (!posts.length) {
            lines.push("Which source should I read? Mention a channel, paste two message links or reply “this channel from the beginning”. Legacy archives can also use “include bot posts”.");
        } else {
            if (!notice || notice.length < 140) lines.push(guidance);
            lines.push(ready ? "Use **create all**, **create 1, 3**, or the page button for editable drafts. Originals stay in place." : "Use **include 1** to restore a group, or cancel to finish.");
        }
    }
    const content = lines.join("\n");
    return { content: content.length <= 2000 ? content : [lines[0], lines[1], lines[2], ...lines.slice(-2)].join("\n").slice(0, 2000),
        components, allowedMentions: noPings };
}
