import { MessageFlags, type GuildMember, type Message } from "discord.js";
import { getGuide, getPost, lookupDictionary, searchArchive } from "../agent/ReadTools.js";
import { GuildConfigs } from "../config/GuildConfigs.js";
import { BotStateConfigs } from "../features/BotState.js";
import { isFeatureOn, allFeatures } from "../features/Features.js";
import type { GuildHolder } from "../GuildHolder.js";
import { readGuides } from "../guides/GuideStore.js";
import { readHealth } from "../health/ArchiveHealth.js";
import { Notifier } from "../notify/Notifier.js";
import { hasEditorRole } from "../permissions/Permissions.js";
import { collectRows } from "../review/BoardRows.js";
import { briefPage } from "../review/Brief.js";
import { splitText } from "../review/MessagePacking.js";
import { teamLimits, workloadPage, workloads } from "../review/QueueClaims.js";
import { boardRows } from "../review/ReviewBoard.js";
import { queuePage } from "../review/ReviewQueue.js";
import { canIllustrate, page, silent, type Controls, type Page } from "../ui/Design.js";
import { canRead, freshStaff, mayShare } from "./Access.js";
import { RequestError, type Task } from "./Actions.js";
import { RESTRICTED } from "./AgentContext.js";
import { staffHome } from "./StaffHome.js";
import { targetPage, type Target } from "./Target.js";

export async function channelText(message: Message<true>, text: string, controls: Controls[] = []) {
    let last: string | undefined;
    const chunks = splitText(text || "No results.").filter(part => part.trim());
    for (const [i, content] of chunks.entries()) {
        last = (
            await Notifier.reply("command-output", message, {
                content,
                ...(i === chunks.length - 1 && controls.length && { components: controls }),
                allowedMentions: silent,
                flags: [MessageFlags.SuppressNotifications, MessageFlags.SuppressEmbeds],
            })
        ).id;
    }
    return last;
}

async function channelPage(message: Message<true>, view: Page) {
    const self = message.guild.members.me;
    const art = !!self && canIllustrate(message.channel.permissionsFor(self));
    const result = await Notifier.reply("command-output", message, {
        ...(await page(view, art)),
        flags: [MessageFlags.IsComponentsV2, MessageFlags.SuppressNotifications],
    });
    return result.id;
}

export async function shareable(holder: GuildHolder, member: GuildMember, where: string, source: string) {
    if (!(await canRead(holder, member, source)) || !(await mayShare(holder, source, where))) throw new RequestError(RESTRICTED);
}

/** A mention is answered inline. Only public material or data with a compatible source audience can appear here. */
export async function publicView(holder: GuildHolder, message: Message<true>, member: GuildMember, task: Task, target?: Target) {
    const { action, category } = task;
    const where = message.channelId;
    const text = (value: string) => channelText(message, value);
    const show = (view: Page) => channelPage(message, view);
    const number = task.page ?? 1;
    if (target) {
        if (action === "creaReview") return text("Use /crea publish in the submission to choose timelines.");
        await shareable(holder, member, where, target.channel.id);
        const result = await targetPage(target, task, member, false);
        if (!(await freshStaff(holder, member.id))) throw new RequestError(RESTRICTED);
        await shareable(holder, member, where, target.channel.id);
        if (action === "sources") {
            for (const link of result.text.matchAll(/discord\.com\/channels\/\d+\/(\d+)\/\d+/g))
                await shareable(holder, member, where, link[1]);
        }
        return channelText(message, result.text, result.controls);
    }
    switch (action) {
        case "help":
            return show(staffHome(holder));
        case "features":
            return text(
                allFeatures()
                    .filter((key) => isFeatureOn(holder, key))
                    .join("  ·  ")
            );
        case "search":
            return text(await searchArchive(holder, task.text!));
        case "post":
            return text(await getPost(holder, task.text!, (number - 1) * 5936));
        case "define":
            return text(await lookupDictionary(holder, task.text!));
        case "guide":
            return text(await getGuide(holder, category, (number - 1) * 5936));
        case "charter":
            return text((await readGuides(holder)).charter || "No charter is set.");
        case "stats": {
            const stats = await holder.getRepositoryManager().getArchiveStats();
            return text(stats ? `${stats.numSubmissions} submissions  ·  ${stats.numPosts} published` : "No totals available.");
        }
        case "capacity": {
            const limit = holder.getBotState().getConfig(BotStateConfigs.EDITOR_CAPACITY)[member.id];
            return text(
                limit === 0
                    ? "New assignments paused."
                    : limit
                      ? `Your limit is ${limit} open reviews.`
                      : "You have no review limit."
            );
        }
        case "settings":
        case "budget":
            return text("Use /llama ask for administrator-only details.");
        case "proposals":
            return text("Use /guide review to decide a guide proposal.");
        case "tidy":
            return text("Use /review tidy to approve cleanup suggestions.");
    }
    const forum = holder.getSubmissionsChannelId();
    if (!forum) throw new RequestError("No submissions forum is configured.");
    await shareable(holder, member, where, forum);
    if (action === "health" || action === "scan") {
        const snapshot = readHealth(holder);
        return text(
            snapshot
                ? `${snapshot.issues.length} open issues across ${snapshot.entries} entries. Use /review health to inspect them.`
                : "Use /review health to check this archive."
        );
    }
    const now = Date.now();
    const { rows, authors } = await collectRows(holder, now);
    const visible = rows.filter((row) => !category || row.category?.toUpperCase() === category.toUpperCase());
    const assignments = isFeatureOn(holder, "editorAssignments");
    await shareable(holder, member, where, forum);
    if (action === "brief") return show(briefPage({ rows: visible, now, assignments, staffTools: true, viewer: member.id }));
    if (action === "workload") {
        const roster = await holder.getEditorRotation().roster();
        const limits = await teamLimits(holder,roster.keys());
        return show(
            workloadPage(
                workloads([...roster.keys()], visible, limits, now),
                boardRows(visible, "unassigned", null, now).length,
                holder.getConfigManager().getConfig(GuildConfigs.EDITOR_ROTATION_ENABLED),
                number, category
            )
        );
    }
    const filter = task.filter ?? "all";
    const listed = boardRows(visible, filter, member.id, now);
    return show(
        queuePage(
            listed,
            { filter, number, category },
            now,
            (row) => assignments && hasEditorRole(member, holder) && !authors.get(row.id)?.includes(member.id)
        )
    );
}
