import { MessageFlags, type ButtonInteraction, type ChatInputCommandInteraction } from "discord.js";

/**
 * Slash commands and private staff buttons share these handlers. Options are separate from the real
 * interaction. The actor, permissions, guild and reply methods always come from Discord.
 */
export type ToolInteraction = ChatInputCommandInteraction | ButtonInteraction;
export interface ToolFields {
    getSubcommand(): string;
    getString(key: string, required: true): string;
    getString(key: string): string | null;
    getBoolean(key: string): boolean | null;
    getInteger(key: string): number | null;
    getUser(key: string): { id: string } | null;
}

/** A staff button has already deferred privately while checking roles and the original request. */
export async function beginTool(interaction: ToolInteraction) {
    if (!interaction.deferred && !interaction.replied) await interaction.deferReply({ flags: MessageFlags.Ephemeral });
}
