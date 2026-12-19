import type { Snowflake } from "discord.js";
import { spendingSummary } from "../agent/AgentBudget.js";
import { GuildConfigs } from "../config/GuildConfigs.js";
import { BotStateConfigs, isoWeek } from "../features/BotState.js";
import { isFeatureOn } from "../features/Features.js";
import type { GuildHolder } from "../GuildHolder.js";
import { Notifier } from "../notify/Notifier.js";
import { renderDigestSections } from "./BoardSections.js";
import { collectRows } from "./BoardRows.js";
import { digestNumbers, rowLine, waited, waitingOn, type BoardRow } from "./ReviewBoard.js";

/**
 * The weekly staff digest (plan §11.9 I, §11.6.2 "reminders without noise"; flag reviewBoard): once per ISO week, from
 * the day tasks, one message in the digest channel (if set) with the numbers that show whether maintenance is getting
 * easier, and a DM to each subscriber (`/review digest on`) listing only what waits on them. No reminder is ever
 * posted in a thread.
 */

const DAY = 86_400_000;

/** The digest's text for the archive (without the per-person part). */
export async function digestText(holder: GuildHolder, rows: readonly BoardRow[], now: number): Promise<string> {
    const numbers = digestNumbers(rows, now);
    const lines = [`**Weekly staff digest · ${isoWeek(now - DAY)}**`];
    lines.push(`Endorsement backlog: ${numbers.backlog}${numbers.medianWait !== null ? ` · median wait ${waited(now - numbers.medianWait, now)}` : ""} · stuck: ${numbers.stuck}`);
    if (numbers.oldest.length > 0) lines.push("Waiting longest:", ...numbers.oldest.map(row => rowLine(row, now)));
    if (isFeatureOn(holder, "editorAssignments")) {
        const waiting = rows.filter(row => row.turn === "reviewers" || row.turn === "editor");
        const unassigned = waiting.filter(row => !row.assignment?.id).length;
        const changed = waiting.filter(row => row.assignment?.seen === "changed").length;
        lines.push(`Editor reviews: ${unassigned} unassigned · ${changed} changed since the editor's last look`);
    }

    // Bot messages in threads outside the panel, last week (§11.7: the target is zero).
    const counts = holder.getBotState().getConfig(BotStateConfigs.NOTICE_COUNTS);
    const lastWeek = isoWeek(now - 7 * DAY);
    const week = counts?.current.week === lastWeek ? counts.current : counts?.previous?.week === lastWeek ? counts.previous : null;
    if (week) {
        const inThreads = Object.values(week.threads).reduce((sum, n) => sum + n, 0);
        lines.push(`Bot messages in threads outside the panel last week: ${inThreads} (target 0)${week.capped > 0 ? ` · ${week.capped} dropped by the safety cap` : ""}`);
    }

    const spend = spendingSummary(holder, now);
    if (spend.tokens > 0 || isFeatureOn(holder, "submissionAgent")) {
        lines.push(`AI this month: ${spend.tokens.toLocaleString("en-US")} of ${spend.cap.toLocaleString("en-US")} tokens${spend.cap > 0 ? ` (${Math.round(100 * spend.tokens / spend.cap)}%)` : ""}`);
    }
    for (const section of await renderDigestSections(holder, now)) lines.push(`**${section.title}**`, ...section.lines);
    return lines.join("\n");
}

/** Sends the digest once per week. Called from the day tasks; nothing with the flag off. */
export async function staffDigestIfDue(holder: GuildHolder, now = Date.now()): Promise<void> {
    if (!isFeatureOn(holder, "reviewBoard")) return;
    const config = holder.getConfigManager();
    const channelId = config.getConfig(GuildConfigs.DIGEST_CHANNEL_ID);
    const subscribers = config.getConfig(GuildConfigs.DIGEST_SUBSCRIBERS);
    if (!channelId && subscribers.length === 0) return;
    const state = holder.getBotState();
    const week = isoWeek(now);
    if (state.getConfig(BotStateConfigs.REVIEW_STATE)?.digestWeek === week) return;
    state.setConfig(BotStateConfigs.REVIEW_STATE, { ...state.getConfig(BotStateConfigs.REVIEW_STATE), digestWeek: week });

    const { rows, endorsers, authors } = await collectRows(holder, now);
    if (channelId) {
        const channel = await holder.getGuild().channels.fetch(channelId).catch(() => null);
        if (channel && channel.isSendable()) {
            const text = await digestText(holder, rows, now);
            await Notifier.send("digest", channel, { content: text.slice(0, 2000), allowedMentions: { parse: [] } }).catch(error => console.error("Failed to post the staff digest:", error));
        }
    }
    for (const userId of subscribers) await sendOwnDigest(holder, userId as Snowflake, rows, endorsers, authors, now);
}

async function sendOwnDigest(holder: GuildHolder, userId: Snowflake, rows: readonly BoardRow[], endorsers: Map<string, string[]>, authors: Map<string, string[]>, now: number): Promise<void> {
    const mine = waitingOn(rows, userId, row => endorsers.get(row.id) ?? [], row => authors.get(row.id) ?? [], now);
    if (mine.length === 0) return;
    const user = await holder.getBot().client.users.fetch(userId).catch(() => null);
    if (!user) return;
    const lines = [`**Your reviews in ${holder.getGuild().name}**`, ...mine.slice(0, 15).map(row => rowLine(row, now))];
    if (mine.length > 15) lines.push(`and ${mine.length - 15} more`);
    lines.push("-# Weekly. Stop these with /review digest off.");
    await Notifier.send("digest", user, { content: lines.join("\n").slice(0, 2000), allowedMentions: { parse: [] } }).catch(() => { /* DMs closed */ });
}
