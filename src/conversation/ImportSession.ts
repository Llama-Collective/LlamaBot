import { editMessage } from "../ui/Outbound.js";
import { importTools } from "./ImportTools.js";
import type { ImportPlan } from "../staff/AgentTools.js";
import { ChannelType, MessageFlags, type ButtonInteraction, type Message } from "discord.js";
import type { GuildHolder } from "../GuildHolder.js";
import type { Button } from "../interface/Button.js";
import { isFeatureOn } from "../features/Features.js";
import { answerEphemeral } from "../interaction/Reply.js";
import { Notifier } from "../notify/Notifier.js";
import { freshStaff } from "../staff/Access.js";
import { page, canIllustrate, privateScreen, type Page } from "../ui/Design.js";
import { findJob, Job, JobStopped } from "../staff/Jobs.js";
import { ConversationError, safeTitle, type Range, type SourceMessage } from "./ConversationRules.js";
import { makeConversationSubmission } from "./ConversationSubmission.js";
import type { Destination } from "./ConversationAccess.js";
import { checkRange, importAccess, readGroup, scanHistory, unchanged, type CommandStamp, type ImportRange } from "./ImportHistory.js";
import { groupPosts, PER_PAGE, receiptKey, refine, selectedIndices, type Grouping } from "./ImportPlan.js";
import { available, cancelled, currentPage, importGuide, importButton, importControl, pageCount, preview, summary, type Session } from "./ImportPreview.js";
import { clarify, groupingHint, importRange, importStep, type Step } from "./ImportRequests.js";

const active = new WeakMap<GuildHolder, Map<string, Session>>();
const key = (channel: string, editor: string) => channel + "/" + editor;
const stamp = (message: Message<true>): CommandStamp => ({ id: message.id, by: message.author.id, content: message.content });

function lookup(holder: GuildHolder, channel: string, editor: string) {
    const session = active.get(holder)?.get(key(channel, editor));
    if (session && findJob(holder, session.job.id)?.active) return session;
}

function close(session: Session, status: "completed" | "cancelled" | "failed") {
    const { job } = session;
    const sessions = active.get(job.holder);
    const handle = key(job.info.channel!, job.info.owner!);
    if (sessions?.get(handle) === session) sessions.delete(handle);
    if (job.active) job.finish(status);
}

/** Ordinary channel messages, unrelated mentions and replies to other people's previews pass through. */
export function importFollowup(holder: GuildHolder, message: Message<true>, directed: string | null): boolean {
    const session = lookup(holder, message.channelId, message.author.id);
    if (!session || !directed) return false;
    if (message.reference?.messageId) return message.reference.messageId === session.prompt;
    const step = importStep(directed);
    if (step?.kind === "source") return /^(?:import\b|use\b|from\b|include\b|exclude\b|this\b|last\b|<#|https?:\/\/)/i.test(directed);
    return !!step || /^import\b/i.test(directed);
}

function snapshotLayout(session: Session) {
    return { posts: session.posts.map(post => ({ ...post })), grouping: session.grouping, page: session.page };
}

function regroup(session: Session, by: Grouping) {
    if (session.posts.some(p => p.receipt)) throw new ConversationError("Finish or cancel this import before regrouping. Completed drafts will stay in their panels.");
    session.grouping = by;
    session.posts = groupPosts(session.scanned, by);
    if (session.override && session.posts.length === 1) session.posts[0].title = session.override;
    session.page = 0;
}

async function createDrafts(session: Session, message: Message<true>, confirmation: CommandStamp, spec: string,
    report: (text: string) => Promise<void>) {
    const { job, posts, range, origin } = session;
    const holder = job.holder;
    const ids = selectedIndices(spec, posts.length, session.page).filter(i => available(posts[i]));
    if (!ids.length) throw new ConversationError("No pending groups in that selection. Include a skipped group or select another page.");
    session.undo = undefined;
    const before = session.created + session.reused;
    for (const [i, index] of ids.entries()) {
        const group = posts[index];
        const channel = group.rows[0].channel;
        job.progress("Creating drafts", i, ids.length);
        await report(`Checking group ${index + 1}  ·  ${summary(session)}. Completed drafts will be kept if you stop.`);
        const access = async () => {
            job.checkpoint();
            const channels = new Map<string, typeof group.rows>();
            for (const ref of group.rows) {
                const list = channels.get(ref.channel) ?? [];
                list.push(ref);
                channels.set(ref.channel, list);
            }
            const byId = new Map<string, SourceMessage>();
            let destination: Destination | undefined;
            for (const [key, refs] of channels) {
                const checked = await importAccess(holder, message, key);
                const source = checked.source;
                const allowed = range.picks ? refs.every(ref => range.picks!.some(pick =>
                    pick.channel === key && (!pick.message || pick.message === ref.id))) :
                    key === range.source || source.isThread() && source.parentId === range.source;
                if (!allowed || source.type === ChannelType.GuildForum || destination && destination.forum.id !== checked.destination.forum.id) {
                    throw new ConversationError("The source changed. Check the selected channels and try again.");
                }
                destination = checked.destination;
                const rows = await readGroup(source, message, range, { ...group, rows: refs }, job);
                for (const row of rows) byId.set(row.id, row);
            }
            if (!destination || byId.size !== group.rows.length) throw new ConversationError("Check the source messages before trying again.");
            await unchanged(message, origin);
            if (confirmation.id !== origin.id) await unchanged(message, confirmation);
            job.checkpoint();
            return { rows: group.rows.map(ref => byId.get(ref.id)!), destination };
        };
        const { rows, destination } = await access();
        const result = await makeConversationSubmission(holder, {
            requester: origin.by, command: origin.id, channel, rows, title: group.title, destination, receiptKey: receiptKey(group),
            range: { start: rows[0].id, end: rows.at(-1)!.id },
            refresh: async () => {
                return (await access()).destination;
            },
        });
        group.receipt = result.thread.id;
        if (result.reused) session.reused++; else session.created++;
        job.progress("Creating drafts", session.created + session.reused - before, ids.length);
    }
    return `Finished ${ids.length} group${ids.length === 1 ? "" : "s"}. Open the linked submissions to check the details and confirm credit.`;
}

type Update = (payload: Page) => Promise<void>;
const simple = (description: string): Page => ({ title: "Check the import", description, tone: "waiting" });
const artAllowed = (message: Message<true>) => {
    const me = message.guild.members.me;
    return !!me && canIllustrate(message.channel.permissionsFor(me));
};

async function exchange(session: Session, message: Message<true>, body: string, step: Step | undefined, update: Update, initial = false, prepared?: ImportPlan) {
    const { job, origin } = session;
    const holder = job.holder;
    const confirmation = stamp(message);
    session.version++;
    const show = async (notice: string, finished = false) => {
        job.checkpoint();
        if (session.scanned.length) await checkRange(holder, message, session.range);
        job.checkpoint();
        await update(preview(session, notice, finished));
        if (finished) close(session, "completed");
        else job.wait(session.posts.length ? "Reviewing groups" : "Choosing source", () => {
            close(session, "cancelled");
            // A stop from the jobs screen or an expired preview retires its public buttons too.
            const post = session.output;
            if (post) void page(cancelled(session)).then(result => editMessage(post, result)).catch(() => {});
        });
    };
    let lastReport = 0;
    const report = async (text: string) => {
        if (Date.now() - lastReport < 12_000) return;
        lastReport = Date.now();
        await update({ title: job.stage, description: text, tone: "blue", footer: job.id });
    };
    session.busy = true;
    try {
        await job.run(async () => {
            if (!isFeatureOn(holder, "conversationSubmissions") || !await freshStaff(holder, origin.by)) {
                throw new ConversationError("Only current staff can continue this import.");
            }
            if (step?.kind === "cancel") {
                job.stop();
                throw new JobStopped();
            }
            if (!initial) await unchanged(message, origin);
            if (!initial && session.scanned.length) await checkRange(holder, message, session.range);
            if (!step) {
                job.progress("Clarifying the preview");
                step = await clarify(holder, (session.question ? "Your last question: " + session.question + "\nEditor reply: " : "") + body, currentPage(session), session.page * PER_PAGE + 1, importTools(session,message));
            }
            job.checkpoint();
            session.question = undefined;
            let notice = "";
            let finished = false;
            switch (step.kind) {
                case "cancel": throw new JobStopped();
                case "source":
                case "rescan": {
                    let range = session.range;
                    if (step.kind === "source") {
                        const explicit = /<#\d+>|https?:\/\/|\bthis (?:channel|thread|forum)\b/i.test(body);
                        const choice = importRange(holder, message, body, origin.id);
                        if (!explicit) choice.source = session.range.source;
                        if (!explicit && /\b(?:include|exclude) (?:bot|webhook|relay)/i.test(body)) {
                            range = { ...session.range, includeRelays: choice.includeRelays };
                        } else range = choice;
                    }
                    if (session.created || session.reused) {
                        throw new ConversationError("Some groups are already submitted. Finish or cancel this plan before rescanning. Your drafts will be kept.");
                    }
                    if (initial && prepared) {
                        await unchanged(message, origin);
                        await checkRange(holder,message,range);
                        session.scanned = prepared.scanned;
                        regroup(session, prepared.grouping);
                        notice = session.posts.length ? "Does each group belong in one submission?" :
                            "No eligible messages found. Check the source or include legacy bot posts.";
                        break;
                    }
                    if (initial && /^(?:import|import help|help (?:me|us) (?:make|create) (?:a )?submission|(?:start|begin) (?:an )?import)[.!?]*$/i.test(body.trim())) {
                        notice = "";
                        break;
                    }
                    job.progress("Scanning history");
                    await report("I’ll show a preview before creating any drafts.");
                    const scan = await scanHistory(holder, message, origin.id, range, job, count =>
                        report(`${count} eligible messages so far. You can stop from the jobs list.`));
                    await unchanged(message, origin);
                    session.scanned = scan;
                    session.range = range;
                    session.undo = undefined;
                    regroup(session, groupingHint(body) ?? session.grouping);
                    notice = !scan.length ? "I couldn’t find eligible messages. Check the channel or include legacy bot posts." :
                        "Does each group belong in one submission?";
                    break;
                }
                case "page":
                    session.page = step.move === "next" ? session.page + 1 : step.move === "previous" ? session.page - 1 :
                        step.move === "current" ? session.page : step.move - 1;
                    break;
                case "help": notice = "Try \`one per title\`, \`merge 1 2\` or \`only 2-5\`. Open Examples for more."; break;
                case "undo": {
                    if (!session.undo) throw new ConversationError("There are no preview edits to undo.");
                    Object.assign(session, session.undo);
                    session.undo = undefined;
                    notice = "Undid the last preview change.";
                    break;
                }
                case "create":
                    if (!session.posts.length) throw new ConversationError("Choose a source and review the groups first.");
                    notice = await createDrafts(session, message, confirmation, step.spec, report);
                    finished = !session.posts.some(available);
                    break;
                case "question": notice = session.question = step.text; break;
                default: {
                    const old = snapshotLayout(session);
                    if (step.kind === "group") regroup(session, step.by);
                    else refine(session.posts, step, session.page);
                    session.undo = old;
                    notice = "Mention me with \`undo\` to go back.";
                }
            }
            session.page = Math.min(Math.max(0, session.page), pageCount(session) - 1);
            await show(notice, finished);
        });
    } catch (error) {
        if (job.signal.aborted || error instanceof JobStopped) {
            close(session, "cancelled");
            await update(cancelled(session)).catch(() => {});
        } else {
            const explain = error instanceof ConversationError ? error.message : "I couldn’t finish this step. Check my access and retry.";
            if (!(error instanceof ConversationError)) console.warn("Import step failed", job.id, error instanceof Error ? error.name : "unknown");
            if (!initial && isFeatureOn(holder, "conversationSubmissions") && await freshStaff(holder, origin.by)) {
                try {
                    await unchanged(message, origin);
                    await show(explain);
                    return;
                } catch { /* never show a preview after losing access */ }
            }
            close(session, "failed");
            await update(simple(`${explain} ${summary(session)}.`)).catch(() => {});
        }
    } finally {
        session.busy = false;
    }
}

export async function handleImport(holder: GuildHolder, message: Message<true>, body: string, fallback?: Range, title?: string, prepared?: ImportPlan) {
    const sessions = active.get(holder) ?? new Map<string, Session>();
    active.set(holder, sessions);
    const handle = key(message.channelId, message.author.id);
    let session = lookup(holder, message.channelId, message.author.id);
    let progress = session?.output;
    const update: Update = async payload => {
        const view = await page(payload, artAllowed(message), message);
        if (progress) await editMessage(progress, view);
        else progress = await Notifier.reply("command-output", message, {
            ...view, flags: [MessageFlags.IsComponentsV2, MessageFlags.SuppressNotifications],
        });
        if (session) {
            session.prompt = progress.id;
            session.output = progress;
        }
    };
    if (session) {
        if (prepared) return; // A new preview cannot replace someone’s open selection.
        const step = importStep(body);
        if (session.busy) {
            if (step?.kind === "cancel" && await freshStaff(holder, session.origin.by)) session.job.stop();
            return;
        }
        await exchange(session, message, body, step ?? undefined, update);
        return;
    }
    if (!await freshStaff(holder, message.author.id)) {
        await update(simple("Only editors, moderators and admins can plan an import."));
        return;
    }
    if (lookup(holder, message.channelId, message.author.id)) return; // another request won during the role check
    let range: ImportRange;
    try {
        range = prepared?.range ?? importRange(holder, message, body, message.id, fallback);
    } catch (error) {
        await update(simple(error instanceof ConversationError ? error.message : "Check your source and try again."));
        return;
    }
    const job = new Job(holder, { kind: "Conversation import", owner: message.author.id, channel: message.channelId });
    session = {
        job, origin: stamp(message), range, scanned: [], posts: [], page: 0, prompt: "", version: 0, created: 0, reused: 0,
        grouping: groupingHint(body) ?? (fallback || /\b(?:a|one) (?:new )?submission\b/i.test(body) ? "together" : "auto"),
        override: title && safeTitle(title), busy: true,
    };
    sessions.set(handle, session);
    await exchange(session, message, body, { kind: "rescan" }, update, true, prepared);
}

export class ImportButton implements Button<string> {
    readonly customId = importControl;
    readonly queuesTarget = true;
    getID() { return importControl.id; }
    getBuilder() { return importButton("expired", "Review import"); }

    async execute(holder: GuildHolder, interaction: ButtonInteraction, value: string) {
        const [id, version, action] = value.split(":");
        const session = lookup(holder, interaction.channelId, interaction.user.id);
        if (!session || session.busy || session.job.id !== id || String(session.version) !== version ||
            !["prev","next","create","cancel","help"].includes(action) || session.prompt !== interaction.message.id ||
            !isFeatureOn(holder, "conversationSubmissions")) {
            return answerEphemeral(interaction, "This preview is no longer active for you. Ask for your current jobs.");
        }
        if (action === "help") {
            if (!await freshStaff(holder, interaction.user.id)) return answerEphemeral(interaction, "Staff access required.");
            await interaction.reply(privateScreen(await page(importGuide(), canIllustrate(interaction.appPermissions), interaction)));
            return;
        }
        session.busy = true;
        try {
            await interaction.deferUpdate();
            const command = await interaction.channel?.messages.fetch({ message: session.origin.id, force: true, cache: false }).catch(() => null);
            if (!command?.inGuild() || command.author.id !== interaction.user.id || command.content !== session.origin.content ||
                command.guildId !== holder.getGuildId() || !await freshStaff(holder, interaction.user.id)) {
                close(session, "failed");
                await interaction.editReply(await page(simple("The request or your access changed. Start again.")));
                return;
            }
            const step: Step = action === "cancel" ? { kind: "cancel" } : action === "create" ? { kind: "create", spec: "page" } :
                { kind: "page", move: action === "next" ? "next" : "previous" };
            await exchange(session, command, "", step, async payload => { await interaction.editReply(await page(payload, canIllustrate(interaction.appPermissions), interaction)); });
        } finally {
            session.busy = false;
        }
    }
}
