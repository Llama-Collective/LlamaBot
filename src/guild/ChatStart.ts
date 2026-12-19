/** Only a mention written outside quotes and code can start a conversation. Discord also
 * supplies implicit mentions for replies, even when the author only wants to cite a message. */
export function writtenMention(content: string, botUserId: string, botRoleId?: string | null) {
    if (!botUserId || !content.includes("<@")) return;
    const visible = content.replace(
        /\x60\x60\x60[\s\S]*?(?:\x60\x60\x60|(?![\s\S]))|\x60[^\n\x60]*\x60|^ *>>>[\s\S]*$|^ *>[^\n]*|\\<@/gm,
        (match) => " ".repeat(match.length)
    );
    const mentions = [`<@${botUserId}>`, `<@!${botUserId}>`, ...(botRoleId ? [`<@&${botRoleId}>`] : [])];
    for (const tag of mentions) {
        const at = visible.indexOf(tag);
        if (at >= 0) return { tag, at };
    }
}

export function explicitlyMentions(content: string, botUserId: string, botRoleId?: string | null): boolean {
    return !!writtenMention(content, botUserId, botRoleId);
}
