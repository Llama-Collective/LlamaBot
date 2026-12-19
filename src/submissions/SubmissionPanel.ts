import { statusTags } from "../guild/ForumTags.js";
import { isOpenStatus } from "./SubmissionRules.js";
import type { PanelExtras } from "./PanelSections.js";
import { editMessage } from "../ui/Outbound.js";
import { isDeepStrictEqual } from "node:util";
import { ChannelType, ComponentType, type APIEmbedField, type Message } from "discord.js";
import { StarterEmbed } from "../embed/StarterEmbed.js";
import { refreshTestingCredits } from "../crea/TestingCredits.js";
import { canIllustrate } from "../ui/Design.js";
import { Notifier } from "../notify/Notifier.js";
import type { Submission } from "./Submission.js";
import { SubmissionConfigs } from "./SubmissionConfigs.js";
import { refreshDraftThumbnail } from "./RevisionPosting.js";
import { statusTagNames } from "./SubmissionRules.js";
import { SubmissionTagNames, SubmissionTags } from "./SubmissionTags.js";

/** A submission thread's pinned status panel (the starter embed and its buttons) and its status forum tags. */

/** Posts and pins the panel when the submission has none yet, and tags a new thread "New". */
export async function checkStatusMessage(submission: Submission) {
    const config = submission.getConfigManager();
    const statusMessageId = config.getConfig(SubmissionConfigs.STATUS_MESSAGE_ID);
    if (!statusMessageId) {
        // post initial message
        const starterEmbed = await StarterEmbed.create(submission);
        const channel = await submission.getSubmissionChannel();
        if (!channel) {
            return;
        }
        const message = await Notifier.send("panel", channel, await starterEmbed.payload(canIllustrate(channel.permissionsFor(channel.client.user))));
        message.pin().catch(error => console.error("Could not pin the submission panel:", error));
        config.setConfig(SubmissionConfigs.STATUS_MESSAGE_ID, message.id);
        void refreshTestingCredits(submission);

        // set new tag
        if (channel.parentId) {
            const forumChannel = await submission.getGuildHolder().getGuild().channels.fetch(channel.parentId);
            if (forumChannel && forumChannel.type === ChannelType.GuildForum) {
                const newTag = forumChannel.availableTags.find(tag => tag.name === SubmissionTagNames.NEW);
                if (newTag) {
                    // check if tag is already applied
                    if (channel.appliedTags && channel.appliedTags.includes(newTag.id)) {
                        return;
                    }
                    const tags = statusTags([newTag.id], channel.appliedTags);
                    if (tags.includes(newTag.id)) await channel.setAppliedTags(tags);
                }
            }
        }
    }
}

/** Redraws the panel message from the submission's current state. */
export async function renderPanel(submission: Submission, message: Message, existingPanel?:StarterEmbed) {
    void refreshTestingCredits(submission);
    const starterEmbed = existingPanel ?? await StarterEmbed.create(submission);
    const channel = message.channel;
    const art = !channel.isDMBased() && canIllustrate(channel.permissionsFor(message.client.user));
    const options = await starterEmbed.payload(art);
    const icon = options.files[0]?.name;
    const existing = icon && message.attachments?.find(file => file.name === icon);
    // Keep the same Discord attachment across refreshes of the same state.
    if (existing) await editMessage(message, { ...options, files: [], attachments: [{ id: existing.id }] });
    else await editMessage(message, options);
}

// Compare the meaningful button data in display order. Discord assigns row/button IDs
// and may include false for default flags that the builders leave out.
function checklistButtons(rows: Message["components"] | ReturnType<StarterEmbed["getRows"]>) {
    return rows.map((row) => {
        const data = row.toJSON();
        if (data.type !== ComponentType.ActionRow) return null;
        return data.components.map((item) => {
            if (item.type !== ComponentType.Button || "sku_id" in item) return null;
            return [
                "custom_id" in item ? item.custom_id : undefined,
                "url" in item ? item.url : undefined,
                item.style,
                item.label,
                item.disabled ?? false,
                item.emoji?.id ?? item.emoji?.name,
            ];
        });
    });
}

function checklistFields(fields: APIEmbedField[] = []) {
    return fields.map(({ name, value, inline }) => [name, value, inline ?? false]);
}

/** Upgrade a pre-existing checklist on demand. Never re-post it, ping anyone, unarchive a
 * discussion or run the submission's status transition machinery just because More was opened. */
export async function refreshViewedPanel(submission:Submission,message:Message,extras:PanelExtras):Promise<void> {
    const cfg = submission.getConfigManager();
    const holder = submission.getGuildHolder();
    if (message.id !== cfg.getConfig(SubmissionConfigs.STATUS_MESSAGE_ID) || message.channelId !== submission.getId() ||
        message.guildId !== holder.getGuildId() || message.author.id !== holder.getBot().client.user?.id ||
        message.webhookId || !message.channel.isThread() || message.channel.archived || message.channel.locked ||
        !isOpenStatus(cfg.getConfig(SubmissionConfigs.STATUS))) return;
    await refreshDraftThumbnail(submission).catch(() => console.warn("Could not update the draft thumbnail while opening More."));
    const previous = message.embeds[0];
    const current = await StarterEmbed.create(submission, extras);
    const data = current.getEmbed().data;
    const expectedIcon = current.getIconName();
    const displayedIcon = previous?.thumbnail?.url.split("?")[0].split("/").at(-1);
    const needsIcon = expectedIcon && expectedIcon !== displayedIcon &&
        canIllustrate(message.channel.permissionsFor(message.client.user));
    if (
        !needsIcon &&
        previous?.description === data.description &&
        previous?.title === data.title &&
        previous?.footer?.text === data.footer?.text &&
        isDeepStrictEqual(checklistFields(previous?.fields), checklistFields(data.fields)) &&
        isDeepStrictEqual(checklistButtons(message.components), checklistButtons(current.getRows()))
    ) return;
    await renderPanel(submission, message, current);
}

/** Sets the thread's status tags (status, locked, on hold), keeping every tag that is not a status tag. */
export async function updateTags(submission: Submission) {
    const channel = await submission.getSubmissionChannel();
    if (!channel) {
        console.error('Submission channel not found, cannot update tags');
        return; // No channel found, cannot update tags
    }

    if (!channel.parentId) {
        console.error('Submission channel has no parent channel, cannot update tags');
        return; // No parent channel, cannot update tags
    }


    const forumChannel = await submission.getGuildHolder().getGuild().channels.fetch(channel.parentId);
    if (!forumChannel || forumChannel.type !== ChannelType.GuildForum) {
        console.error('Parent channel is not a forum channel, cannot update tags');
        return;
    }

    const availableTags = forumChannel.availableTags;
    const currentTags = channel.appliedTags;

    const config = submission.getConfigManager();
    const newTagNames = statusTagNames(
        config.getConfig(SubmissionConfigs.STATUS),
        config.getConfig(SubmissionConfigs.IS_LOCKED),
        config.getConfig(SubmissionConfigs.ON_HOLD),
    );

    const newTags = [];
    for (const tagName of newTagNames) {
        const tag = availableTags.find(t => t.name === tagName);
        if (tag) {
            newTags.push(tag.id);
        }
    }

    const independent: string[] = [];
    currentTags.forEach(tagId => {
        const tag = availableTags.find(t => t.id === tagId);
        if (tag && !SubmissionTags.find(t => t.name === tag.name)) {
            // If the tag is not a standard submission tag, we keep it
            independent.push(tag.id);
        }
    });

    const desired = statusTags(newTags,independent);
    if (desired.length !== currentTags.length || desired.some(id => !currentTags.includes(id))) {
        await channel.setAppliedTags(desired);
    }
}
