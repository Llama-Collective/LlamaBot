import { markBoardDirty } from "../review/BoardMessage.js";
import { discordUrl } from "../ui/DiscordLimits.js";
import { embedGroups } from "../ui/Messages.js";
import { color } from "../ui/Colors.js";
import {
    ActionRowBuilder,
    ApplicationCommandType,
    ContextMenuCommandBuilder,
    EmbedBuilder,
    InteractionContextType,
    MessageFlags,
    StringSelectMenuBuilder,
    StringSelectMenuOptionBuilder,
    type ContextMenuCommandInteraction,
    type Message,
    type MessageComponentInteraction,
    type RepliableInteraction,
    type StringSelectMenuInteraction,
} from "discord.js";
import { translateText } from "../agent/Translate.js";
import { captureMessage, messageFiles } from "../candidates/CandidateCapture.js";
import { redraw } from "../candidates/CandidatesView.js";
import { one } from "../components/CustomIds.js";
import { isFeatureOn } from "../features/Features.js";
import { AutoLookup } from "../guild/AutoLookup.js";
import type { GuildHolder } from "../GuildHolder.js";
import type { ContextMenuCommand } from "../interface/ContextMenuCommand.js";
import type { Menu } from "../interface/Menu.js";
import { answerEphemeral } from "../interaction/Reply.js";
import { canEditSubmission } from "../permissions/Permissions.js";
import type { Submission } from "../submissions/Submission.js";
import { SubmissionConfigs } from "../submissions/SubmissionConfigs.js";
import { ReferenceType, tagReferencesInText, transformOutputWithReferencesForDiscord, type DictionaryTermReference } from "../utils/ReferenceUtils.js";
import { truncateStringWithEllipsis } from "../utils/StringUtils.js";
import { markAsChatter, markAsFeedback, MENU_ACTIONS, menuActions, type MenuAction } from "./LlamaBotMenuRules.js";

/**
 * The one right-click entry, "Apps → LlamaBot…" (decision 69, plan §11.3 H): a private select of only the actions that
 * fit the message — Use in post (fileCandidates), Mark as feedback / Mark as chatter (decisions 28, 72), Look up (the
 * archive entries and dictionary terms it mentions, as auto-lookup finds them, decision 75) and Translate
 * (submissionAgent, decision 77). Every answer is ephemeral; nothing is posted in the channel.
 */

const MENU_SELECT = one("lm-act");

/** The submission whose thread the interaction is in (null elsewhere). */
async function submissionOf(guildHolder: GuildHolder, interaction: RepliableInteraction): Promise<Submission | null> {
    const channel = interaction.channel;
    if (!channel?.isThread() || channel.parentId !== guildHolder.getSubmissionsChannelId()) return null;
    return guildHolder.getSubmissionsManager().getSubmission(channel.id);
}

/** Embeds for the archive entries (as auto-lookup finds them) and the dictionary terms the text mentions. */
async function lookupEmbeds(guildHolder: GuildHolder, content: string): Promise<EmbedBuilder[]> {
    if (!content.trim()) return [];
    const embeds: EmbedBuilder[] = await new AutoLookup(guildHolder).getReferenceEmbedsFromMessage(content, true, false, 3).catch(error => {
        console.error("Look up of archive entries failed:", error);
        return [];
    });
    const dictionary = guildHolder.getDictionaryManager();
    const index = await dictionary.getDictionaryTermIndex().catch(() => null);
    if (!index) return embeds;
    const terms = tagReferencesInText(content, index).filter((ref): ref is DictionaryTermReference => ref.type === ReferenceType.DICTIONARY_TERM);
    const seen = new Set<string>();
    for (const term of terms) {
        if (seen.has(term.id) || seen.size >= 3) continue;
        seen.add(term.id);
        const entry = await dictionary.getEntry(term.id).catch(() => null);
        if (!entry) continue;
        const embed = new EmbedBuilder()
            .setTitle(truncateStringWithEllipsis(term.term || entry.terms[0] || "Term", 256))
            .setDescription(truncateStringWithEllipsis(transformOutputWithReferencesForDiscord(entry.definition, entry.references) || "No definition yet.", 1000))
            .setColor(color.teal);
        const url = entry.statusURL || entry.threadURL;
        if (url && discordUrl(url)) embed.setURL(url);
        embeds.push(embed);
    }
    return embeds.slice(0, 10);
}

type Context = { submission: Submission | null; actions: MenuAction[] };

/** Which actions fit this message for this person. */
async function actionsFor(guildHolder: GuildHolder, interaction: RepliableInteraction, message: Message): Promise<Context> {
    const found = await submissionOf(guildHolder, interaction);
    const submission = found && message.id !== found.getId() ? found : null;
    const labels = submission?.getConfigManager().getConfig(SubmissionConfigs.MESSAGE_LABELS) ?? {};
    const items = submission?.getConfigManager().getConfig(SubmissionConfigs.FEEDBACK) ?? [];
    const openItem = items.some(item => item.messageId === message.id && item.state === "open");
    const mayEdit = submission !== null && canEditSubmission(interaction, submission);
    const actions = menuActions({
        inSubmission: submission !== null,
        hasFiles: messageFiles(message).length > 0,
        hasText: message.content.trim().length > 0,
        fileCandidatesOn: isFeatureOn(guildHolder, "fileCandidates"),
        submissionAgentOn: isFeatureOn(guildHolder, "submissionAgent"),
        mayEdit,
        mayLabel: mayEdit || message.author.id === interaction.user.id,
        label: labels[message.id]?.label ?? (openItem ? "feedback" : null),
        lookupFound: (await lookupEmbeds(guildHolder, message.content)).length > 0,
    });
    return { submission, actions };
}

export class LlamaBotMenuCommand implements ContextMenuCommand {
    getID(): string {
        return "LlamaBot…";
    }

    isAvailable(guildHolder: GuildHolder): boolean {
        return isFeatureOn(guildHolder, "messageMenu");
    }

    getBuilder(_guildHolder: GuildHolder): ContextMenuCommandBuilder {
        return new ContextMenuCommandBuilder()
            .setName(this.getID())
            .setType(ApplicationCommandType.Message)
            .setContexts(InteractionContextType.Guild);
    }

    async execute(guildHolder: GuildHolder, interaction: ContextMenuCommandInteraction): Promise<void> {
        if (!this.isAvailable(guildHolder)) {
            await answerEphemeral(interaction, "The LlamaBot… menu is not turned on for this archive.");
            return;
        }
        if (!interaction.isMessageContextMenuCommand()) {
            await answerEphemeral(interaction, "This works on messages.");
            return;
        }
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        const message = interaction.targetMessage;
        const { actions } = await actionsFor(guildHolder, interaction, message);
        if (actions.length === 0) {
            await interaction.editReply("Nothing LlamaBot can do with this message.");
            return;
        }
        const select = new StringSelectMenuBuilder()
            .setCustomId(MENU_SELECT.write(message.id))
            .setPlaceholder("Choose an action")
            .addOptions(actions.map(action => new StringSelectMenuOptionBuilder()
                .setLabel(MENU_ACTIONS[action].label)
                .setDescription(MENU_ACTIONS[action].description)
                .setValue(action)));
        await interaction.editReply({ components: [new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(select)] });
    }
}

/** The menu's select: runs the chosen action on the message, checking again that it fits. */
export class LlamaBotMenuSelect implements Menu<string> {
    readonly customId = MENU_SELECT;

    getID(): string {
        return this.customId.id;
    }

    getBuilder(messageId: string): StringSelectMenuBuilder {
        return new StringSelectMenuBuilder().setCustomId(this.customId.write(messageId));
    }

    async execute(guildHolder: GuildHolder, interaction: StringSelectMenuInteraction, messageId: string): Promise<void> {
        if (!isFeatureOn(guildHolder, "messageMenu")) {
            await answerEphemeral(interaction, "The LlamaBot… menu is not turned on for this archive.");
            return;
        }
        const action = interaction.values[0] as MenuAction | undefined;
        const message = await interaction.channel?.messages.fetch(messageId).catch(() => null) ?? null;
        if (!message || !action) {
            await done(interaction, "That message is gone.");
            return;
        }
        await interaction.deferUpdate();
        const { submission, actions } = await actionsFor(guildHolder, interaction, message);
        if (!actions.includes(action)) {
            await done(interaction, "That no longer fits this message.");
            return;
        }
        switch (action) {
            case "use": {
                if (!submission) return;
                const captured = await captureMessage(submission, message);
                const notice = captured.length === 0 ? "The post already has this message's files." : undefined;
                await redraw(interaction, submission, { messageId: message.id }, notice);
                return;
            }
            case "feedback":
            case "chatter": {
                if (!submission) return;
                const config = submission.getConfigManager();
                const state = { items: config.getConfig(SubmissionConfigs.FEEDBACK) ?? [], labels: config.getConfig(SubmissionConfigs.MESSAGE_LABELS) ?? {} };
                const next = action === "feedback"
                    ? markAsFeedback(state, { id: message.id, authorId: message.author.id, content: message.content, at: message.createdTimestamp }, interaction.user.id, Date.now())
                    : markAsChatter(state, message.id, interaction.user.id);
                config.setConfig(SubmissionConfigs.FEEDBACK, next.items);
                config.setConfig(SubmissionConfigs.MESSAGE_LABELS, next.labels);
                await submission.save();
                markBoardDirty(guildHolder, Date.now(), "review");
                await done(interaction, action === "feedback" ? "Marked as feedback for the post's authors." : "Marked as chatter; it is off the feedback list.");
                submission.statusUpdated().catch(error => console.error("Failed to redraw the panel:", error));
                return;
            }
            case "lookup": {
                const embeds = await lookupEmbeds(guildHolder, message.content);
                const [first, ...other] = embedGroups(embeds);
                await interaction.editReply({ content: first ? "" : "Nothing found.", embeds:first ?? [], components:[], allowedMentions:{parse:[]} });
                for (const group of other) await interaction.followUp({embeds:group, flags:MessageFlags.Ephemeral, allowedMentions:{parse:[]}});
                return;
            }
            case "translate": {
                const translated = await translateText(guildHolder, message.content, submission?.getId() ?? "translate");
                await done(interaction, translated ? truncateStringWithEllipsis(translated, 2000) : "Translation is not available.");
                return;
            }
        }
    }
}

/** Replaces the menu with a short answer (only the person sees it). */
async function done(interaction: MessageComponentInteraction, content: string): Promise<void> {
    const message = { content, components: [], embeds: [], allowedMentions: { parse: [] } };
    try {
        if (interaction.deferred || interaction.replied) await interaction.editReply(message);
        else await interaction.update(message);
    } catch (error) {
        console.error("Error answering the LlamaBot… menu:", error);
    }
}
