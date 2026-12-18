/**
 * When the chat AI starts in a quiet archive (plan §11.7, decision 76): only on an explicit @mention of the bot, or
 * in the channel an admin configured for it (`/mwa llmchannel`), which is an explicit opt-in rather than an accident.
 * Replying to one of the bot's messages no longer starts it, and neither does a reply that only pings the bot (Discord
 * counts that as a mention; the person did not write one). Commands (/ask) are answered by the command itself.
 */

/** Whether the text names the bot: `<@id>`, `<@!id>`, or its own role `<@&id>` (Discord's picker offers either). */
export function explicitlyMentions(content: string, botUserId: string, botRoleId?: string | null): boolean {
    if (!botUserId) return false;
    if (content.includes(`<@${botUserId}>`) || content.includes(`<@!${botUserId}>`)) return true;
    return !!botRoleId && content.includes(`<@&${botRoleId}>`);
}

/** Whether a message starts the chat AI in a quiet archive (before `!ignore` and the warning checks). */
export function quietChatStarts(inLlmChannel: boolean, content: string, botUserId: string, botRoleId?: string | null): boolean {
    return inLlmChannel || explicitlyMentions(content, botUserId, botRoleId);
}
