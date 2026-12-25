import { button, buttons, canIllustrate, count, page, replacePage, sectionPages, sendPrivatePage, type Page, type Section } from "../ui/Design.js";
import { ButtonBuilder, ButtonStyle, type ButtonInteraction, type Interaction, type RepliableInteraction } from "discord.js";
import type { GuildHolder } from "../GuildHolder.js";
import { isFeatureOn } from "../features/Features.js";
import type { Button } from "../interface/Button.js";
import { answerEphemeral } from "../interaction/Reply.js";
import { withSubmission } from "../interaction/SubmissionGuard.js";
import { isAdmin, isEditor, isModerator } from "../permissions/Permissions.js";
import type { Submission } from "../submissions/Submission.js";
import { SubmissionConfigs } from "../submissions/SubmissionConfigs.js";
import type { PendingChange } from "../submissions/SubmissionState.js";
import { getAuthorName, getAuthorKey } from "../utils/AuthorUtils.js";
import { AgentIds, type PendingActionArgs } from "./AgentIds.js";
import { applyPending } from "./ApplyPending.js";
import { sectionsDiff } from "./EditJob.js";
import { findPending, pendingFor, removePending } from "./PendingStore.js";

/**
 * The changes waiting for the person who pressed (decision 68), ephemeral, each with Confirm and Discard. Editors,
 * moderators and admins see everyone's. Confirm applies the change through the same checks as the button the person
 * would otherwise press (ApplyPending); Discard drops it. The panel is redrawn after either.
 */

/** At most this many changes are listed with buttons (five action rows). */
const SHOWN = 5;

export function seesAllPending(interaction: Interaction, submission: Submission): boolean {
    return isAdmin(interaction) || isModerator(interaction) || isEditor(interaction, submission.getGuildHolder());
}

function names(list: readonly string[]): string {
    return list.length > 0 ? list.join(", ") : "none";
}

/** What a change would do, a few short lines. */
async function details(submission: Submission, change: PendingChange): Promise<string[]> {
    const config = submission.getConfigManager();
    switch (change.kind) {
        case "checklist": {
            const lines: string[] = [];
            const why = (key: string) => change.reasons[key] ? ` (${change.reasons[key]})` : "";
            if (change.authors) lines.push(`Authors: ${names(change.authors.map(getAuthorName))}${why("authors")}`);
            if (change.archiveChannelId) lines.push(`Channel: <#${change.archiveChannelId}>${why("channel")}`);
            if (change.tags) lines.push(`Tags: ${names(change.tags.map(tag => tag.name))}${why("tags")}`);
            if (change.imageIds || change.attachmentIds) {
                const files = await submission.getAttachments().catch(() => []);
                const previews = config.getConfig(SubmissionConfigs.STARTER_ZIPS);
                const fileName = (id: string) => previews[id]?.name ?? files.find(file => file.id === id)?.name ?? id;
                if (change.imageIds) lines.push(`Images: ${names(change.imageIds.map(fileName))}${why("images")}`);
                if (change.attachmentIds) lines.push(`Attachments: ${names(change.attachmentIds.map(fileName))}${why("attachments")}`);
            }
            return lines;
        }
        case "authors": {
            const current = config.getConfig(SubmissionConfigs.AUTHORS) ?? [];
            const removed = change.remove.map(key => {
                const author = current.find(other => getAuthorKey(other) === key);
                return author ? getAuthorName(author) : key.replace(/^[a-z]+:/, "");
            });
            return [change.add.length ? `Add: ${names(change.add.map(getAuthorName))}` : "", removed.length ? `Remove: ${names(removed)}` : ""].filter(line => line);
        }
        case "tags": {
            const channelId = config.getConfig(SubmissionConfigs.ARCHIVE_CHANNEL_ID);
            const channel = channelId ? await submission.getGuildHolder().getGuild().channels.fetch(channelId).catch(() => null) : null;
            const available = channel && "availableTags" in channel ? channel.availableTags : [];
            const tagName = (id: string) => available.find(tag => tag.id === id)?.name ?? id;
            return [change.add.length ? `Add: ${names(change.add.map(tagName))}` : "", change.remove.length ? `Remove: ${names(change.remove.map(tagName))}` : ""].filter(line => line);
        }
        case "channel":
            return [`Move to <#${change.archiveChannelId}>`];
        case "edit": return [];
        case "adopt":
        case "alt":
            return ["Not available here."];
    }
}

/** The list and its buttons, for the person. */
export async function pendingPage(submission: Submission, userId: string, seesAll: boolean, receipt?: string, position = 0): Promise<Page> {
    const list = pendingFor(submission, userId, seesAll);
    if (!list.length) return { title: "No pending changes", description: receipt, tone: "muted" };
    const draft = list.some(item => item.kind === "edit") ? await submission.getRevisionsManager().getDraft() : null;
    const sections: Section[] = [];
    for (const change of list) {
        const who = change.forUser !== userId ? `For <@${change.forUser}>` : "";
        const asked = change.sourceMessageId ? `[Original request](https://discord.com/channels/${submission.getGuildHolder().getGuildId()}/${submission.getId()}/${change.sourceMessageId})` : "";
        const meta = [who, `<t:${Math.floor(change.at / 1000)}:R>`, asked].filter(Boolean).join("  ·  ");
        const action = (confirm: boolean) => AgentIds.pendingAction.write({ confirm, id: change.id });
        if (change.kind === "edit") {
            const current = draft && draft.id === change.baseRevisionId ? draft : null;
            const keys = current ? [...new Set([...Object.keys(current.records), ...Object.keys(change.records)])]
                .filter(key => JSON.stringify(current.records[key]) !== JSON.stringify(change.records[key])) : [];
            const parts = current ? sectionsDiff(submission, current.records, change.records, change.styles, keys, 2100) : [];
            if (!parts.length) {
                sections.push({
                    label: change.summary, text: "This suggestion no longer matches the draft. Ask for a fresh edit.",
                    divide: true, controls: buttons(button(action(false), "Discard")),
                });
                continue;
            }
            for (const [i, part] of parts.entries()) {
                const last = i + 1 === parts.length;
                sections.push({
                    label: parts.length === 1 ? change.summary : `Edit · ${i + 1} of ${parts.length}`,
                    text: part + (last ? `\n-# ${meta}` : ""), divide: i === 0,
                    controls: last ? buttons(button(action(true), "Apply edit", ButtonStyle.Success), button(action(false), "Discard")) : undefined,
                });
            }
            continue;
        }
        sections.push({
            label: change.summary, text: [...await details(submission, change), `-# ${meta}`].join("\n"), divide: true,
            controls: buttons(button(action(true),"Confirm",ButtonStyle.Success), button(action(false),"Discard")),
        });
    }
    const pages = sectionPages(sections,SHOWN,3000);
    const i = Math.min(pages.length - 1, Math.max(0,position));
    const nav = [];
    if (i > 0) nav.push(button(AgentIds.pendingList.write(i-1),"Previous"));
    if (i+1 < pages.length) nav.push(button(AgentIds.pendingList.write(i+1),"Next"));
    return {
        pose: "suggestions",
        title: list.length === 1 && list[0].kind === "checklist" ? "Checklist suggestions" : count(list.length,"pending change"),
        description: receipt ?? (list.some(item => item.kind === "checklist")
            ? "Confirm fills in unanswered items. Discard keeps your choices." : undefined), sections: pages[i], tone: "waiting",
        controls: nav.length ? [buttons(...nav)] : [],
        footer: pages.length > 1 ? `Page ${i+1} of ${pages.length}` : undefined,
    };
}

async function redraw(interaction: ButtonInteraction, submission: Submission, receipt?: string, position = 0) {
    const view = await pendingPage(submission, interaction.user.id, seesAllPending(interaction,submission), receipt, position);
    return replacePage(await page(view, canIllustrate(interaction.appPermissions), interaction),interaction.message);
}

/** The changes waiting for the person who pressed, ephemeral. */
export async function showPending(interaction: RepliableInteraction, submission: Submission): Promise<void> {
    const view = await pendingPage(submission, interaction.user.id, seesAllPending(interaction, submission));
    await sendPrivatePage(interaction, view);
}

/** The panel's "Pending (n)". */
export class PendingListButton implements Button<void | number> {
    readonly customId = AgentIds.pendingList;

    getID(): string {
        return this.customId.id;
    }

    getBuilder(count: number): ButtonBuilder {
        return new ButtonBuilder().setCustomId(this.customId.write()).setLabel(`Pending (${count})`).setStyle(ButtonStyle.Primary);
    }

    async execute(guildHolder: GuildHolder, interaction: ButtonInteraction, position?: number | void): Promise<void> {
        const submission = await withSubmission(guildHolder, interaction, null);
        if (!submission) return;
        if (!isFeatureOn(guildHolder, "submissionAgent")) {
            await answerEphemeral(interaction, "The submission agent is not turned on for this archive.");
            return;
        }
        if (typeof position === "number") {
            await interaction.deferUpdate();
            await interaction.editReply(await redraw(interaction,submission,undefined,position));
        } else await showPending(interaction, submission);
    }
}

/** Confirm or Discard one pending change, from the ephemeral list. */
export class PendingActionButton implements Button<PendingActionArgs> {
    readonly customId = AgentIds.pendingAction;

    getID(): string {
        return this.customId.id;
    }

    getBuilder(args: PendingActionArgs, label: string): ButtonBuilder {
        return new ButtonBuilder().setCustomId(this.customId.write(args)).setLabel(label).setStyle(args.confirm ? ButtonStyle.Success : ButtonStyle.Secondary);
    }

    async execute(guildHolder: GuildHolder, interaction: ButtonInteraction, args: PendingActionArgs): Promise<void> {
        const submission = await withSubmission(guildHolder, interaction, null);
        if (!submission) return;
        if (!isFeatureOn(guildHolder, "submissionAgent")) {
            await answerEphemeral(interaction, "The submission agent is not turned on for this archive.");
            return;
        }
        const change = findPending(submission, args.id);
        if (!change) {
            await interaction.update(await redraw(interaction, submission, "That change was already handled."));
            return;
        }
        if (change.forUser !== interaction.user.id && !seesAllPending(interaction, submission)) {
            await answerEphemeral(interaction, "That change is waiting for someone else.");
            return;
        }
        await interaction.deferUpdate();
        let message = "Discarded.";
        if (args.confirm) {
            const result = await applyPending(interaction, submission, change);
            message = result.message;
            // A change that cannot apply as it stands (the post moved on, no permission) stays for its person to discard.
            if (result.ok || change.kind === "adopt" || change.kind === "alt") removePending(submission, change.id);
        } else {
            removePending(submission, change.id);
        }
        await submission.statusUpdated();
        await interaction.editReply(await redraw(interaction, submission, message)).catch(error => console.error("Failed to redraw the pending list:", error));
    }
}
