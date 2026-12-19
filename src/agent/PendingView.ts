import { ActionRowBuilder, ButtonBuilder, ButtonStyle, type ButtonInteraction, type Interaction, type RepliableInteraction } from "discord.js";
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
                const fileName = (id: string) => files.find(file => file.id === id)?.name ?? id;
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
        case "edit": {
            const sections = Object.keys(change.records).length;
            return [`An edit to the draft (${sections} section${sections === 1 ? "" : "s"}); Confirm updates the draft under your name.`];
        }
        case "adopt":
        case "alt":
            return ["Not available here."];
    }
}

/** The list and its buttons, for the person. */
async function pendingMessage(interaction: Interaction, submission: Submission): Promise<{ content: string; components: ActionRowBuilder<ButtonBuilder>[] }> {
    const seesAll = seesAllPending(interaction, submission);
    const list = pendingFor(submission, interaction.user.id, seesAll);
    if (list.length === 0) return { content: "Nothing is waiting for you.", components: [] };
    const shown = list.slice(0, SHOWN);
    const blocks: string[] = [];
    for (const [i, change] of shown.entries()) {
        const who = change.forUser !== interaction.user.id ? ` · for <@${change.forUser}>` : "";
        const asked = change.sourceMessageId ? ` · [request](https://discord.com/channels/${submission.getGuildHolder().getGuild().id}/${submission.getId()}/${change.sourceMessageId})` : "";
        const lines = (await details(submission, change)).map(line => `-# ${line}`);
        blocks.push([`**${i + 1}. ${change.summary}**${who} · <t:${Math.floor(change.at / 1000)}:R>${asked}`, ...lines].join("\n"));
    }
    let content = blocks.join("\n");
    if (list.length > shown.length) content += `\n-# and ${list.length - shown.length} more after these`;
    if (content.length > 1900) content = `${content.slice(0, 1899)}…`;
    const components = shown.map((change, i) => new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder().setCustomId(AgentIds.pendingAction.write({ confirm: true, id: change.id })).setLabel(`Confirm ${i + 1}`).setStyle(ButtonStyle.Success),
        new ButtonBuilder().setCustomId(AgentIds.pendingAction.write({ confirm: false, id: change.id })).setLabel(`Discard ${i + 1}`).setStyle(ButtonStyle.Secondary),
    ));
    return { content, components };
}

/** The changes waiting for the person who pressed, ephemeral. */
export async function showPending(interaction: RepliableInteraction, submission: Submission): Promise<void> {
    const { content, components } = await pendingMessage(interaction, submission);
    await answerEphemeral(interaction, content, { components });
}

/** The panel's "Pending (n)". */
export class PendingListButton implements Button<void> {
    readonly customId = AgentIds.pendingList;

    getID(): string {
        return this.customId.id;
    }

    getBuilder(count: number): ButtonBuilder {
        return new ButtonBuilder().setCustomId(this.customId.write()).setLabel(`Pending (${count})`).setStyle(ButtonStyle.Primary);
    }

    async execute(guildHolder: GuildHolder, interaction: ButtonInteraction): Promise<void> {
        const submission = await withSubmission(guildHolder, interaction, null);
        if (!submission) return;
        if (!isFeatureOn(guildHolder, "submissionAgent")) {
            await answerEphemeral(interaction, "The submission agent is not turned on for this archive.");
            return;
        }
        await showPending(interaction, submission);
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
            await interaction.update(await pendingMessage(interaction, submission));
            await answerEphemeral(interaction, "That change is no longer waiting.");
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
        await interaction.editReply(await pendingMessage(interaction, submission)).catch(error => console.error("Failed to redraw the pending list:", error));
        await answerEphemeral(interaction, message);
    }
}
