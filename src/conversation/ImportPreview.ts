import { ButtonStyle, escapeMarkdown, type Message } from "discord.js";
import { one } from "../components/CustomIds.js";
import { BotStateConfigs } from "../features/BotState.js";
import { button, buttons, clip, count, type Page } from "../ui/Design.js";
import type { Job } from "../staff/Jobs.js";
import type { CommandStamp, ImportRange } from "./ImportHistory.js";
import { PER_PAGE, receiptKey, type Grouping, type ProposedPost, type Scanned } from "./ImportPlan.js";

type Layout = { posts: ProposedPost[]; grouping: Grouping; page: number };
export type Session = Layout & {
    job: Job; output?: Message; origin: CommandStamp; range: ImportRange; scanned: Scanned[];
    prompt: string; version: number; undo?: Layout; question?: string;
    created: number; reused: number; busy: boolean; override?: string;
};

export const importControl = one("staff-import");
export function importButton(id: string, label: string, style: ButtonStyle = ButtonStyle.Secondary) {
    return button(importControl.write(id), label, style);
}

export const pageCount = (session: Session) => Math.max(1, Math.ceil(session.posts.length / PER_PAGE));
export const currentPage = (session: Session) => session.posts.slice(session.page * PER_PAGE, (session.page + 1) * PER_PAGE);
export const available = (post: ProposedPost) => !post.skip && !post.receipt;

const modes: Record<Grouping, string> = {
    auto: "automatic groups", message: "one per message", heading: "title headings",
    together: "combined selection", thread: "one per thread", device: "design files", gap: "30-minute gaps",
};

export const summary = (session: Session) => `${session.created} created · ${session.reused} reused`;

export function importGuide(): Page {
    return {
        title: "Shape the import", icon: "guide", tone: "sand",
        description: "Mention me in every reply to the preview. Use your own words or try an example below.",
        sections: [
            { label: "Choose a source", text: "Mention a channel, paste links, or say \`this channel from the beginning\`. For older relays, add \`include bot posts\`." },
            { label: "Group related messages", text: "\`one per title\`   ·   \`one per file\`   ·   \`merge 1 2\`\n\`split 3 at 2\` starts the next draft at message two." },
            { label: "Choose drafts", text: "\`only 2-5\`   ·   \`skip 3\`   ·   \`rename 1 Sorter\`\nUse \`undo\` to revert your last change." },
            { label: "When you’re ready", text: "\`create 1, 3\`   ·   \`create page\`   ·   \`create all\`\nYou can cancel any time. Finished drafts stay in the forum." },
        ],
    };
}

export function cancelled(session: Session): Page {
    const any = session.created + session.reused;
    return {
        title: "Import cancelled", tone: "muted",
        description: any ? `${summary(session)}. Completed drafts are still available.` : "No drafts were created. The original messages are untouched.",
        footer: session.job.id,
    };
}

/** Show one decision at a time. Only the editor who owns this exact version can act. */
export function preview(session: Session, notice = "", ended = false): Page {
    const { job, posts, page, range, grouping } = session;
    const pages = pageCount(session), visible = currentPage(session);
    const ready = posts.filter(available).length;
    const messages = session.scanned.reduce((sum, item) => sum + item.rows.length, 0);
    const guild = job.holder.getGuildId();
    const prior = job.holder.getBotState().getConfig(BotStateConfigs.CONVERSATION_THREADS);
    const location = range.picks ? `${range.picks.length} selected sources` : `<#${range.source}>`;
    const action = (name: string, title: string, style?: ButtonStyle) => importButton(`${job.id}:${session.version}:${name}`, title, style);
    const help = action("help", "Examples");
    const stop = action("cancel", "Cancel");
    if (!posts.length && !ended) {
        return {
            title: "Which posts should I read?", icon: "source", tone: "sand",
            description: "Mention me with a channel, a forum, message links or “this channel from the beginning”.",
            sections: notice ? [{ text: notice }] : [],
            controls: [buttons(help, stop)], footer: job.id,
        };
    }
    const n = visible.filter(available).length;
    const nav = [];
    if (page > 0) nav.push(action("prev", "Previous"));
    if (page + 1 < pages) nav.push(action("next", "Next"));
    const controls = [];
    if (!ended) {
        if (nav.length) controls.push(buttons(...nav));
        controls.push(buttons(...(n ? [action("create", `Create ${count(n,"draft")}`, ButtonStyle.Primary)] : []), help, stop));
    }
    const details = [location, `${count(messages,"message")} · ${count(posts.length,"group")}`, !ended && modes[grouping],
        range.includeRelays && "includes bot posts"].filter(Boolean).join("  ·  ");
    const completed = ended || session.created || session.reused ? summary(session) : "";
    return {
        context: "Archive import",
        title: ended ? "Drafts ready for review" : ready ? `${count(ready,"group")} ready` : "No groups selected",
        description: [details, completed, notice].filter(Boolean).join("\n\n"),
        tone: ended ? "ready" : "teal", icon: ended ? "review" : "collect",
        sections: visible.map((group, i) => {
            const first = group.rows[0];
            const files = group.rows.reduce((sum, ref) => sum + ref.files, 0);
            const link = `https://discord.com/channels/${guild}/${first.channel}/${first.id}`;
            const state = group.receipt ? `<#${group.receipt}>` : group.skip ? "Skipped" : prior[receiptKey(group)] ? "Already linked" : "";
            const title = escapeMarkdown(clip(group.title.replace(/[\[\]<>]/g, ""), 62));
            const meta = [count(group.rows.length,"message"), files && count(files,"file"),state].filter(Boolean).join("  ·  ");
            return { text: `**${page * PER_PAGE + i + 1}   [${title}](<${link}>)**\n-# ${meta}` };
        }),
        footer: [job.id, pages > 1 && `Page ${page + 1} of ${pages}`, ended ? "Originals kept" :
            n ? "Mention me to adjust, or create this page." : ready ? "Check another page." : "Mention me to include a group."].filter(Boolean).join("  ·  "),
        controls,
    };
}
