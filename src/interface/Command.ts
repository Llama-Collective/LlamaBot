import { AutocompleteInteraction, ChatInputCommandInteraction, SlashCommandBuilder } from "discord.js";
import { GuildHolder } from "../GuildHolder.js";

/**
 * Command interface for defining discord.js commands.
 */
export interface Command {
    /** Archive-wide operations can opt out of locking the thread the command happened to be typed in. */
    usesThreadQueue?(interaction: ChatInputCommandInteraction): boolean;
    /**
     * Returns the custom ID for the command.
     */
    getID(): string;

    /**
     * Returns the command builder
     */
    getBuilder(guildHolder: GuildHolder): SlashCommandBuilder;

    /**
     * Executes the command action.
     */
    execute(guildHolder: GuildHolder, interaction: ChatInputCommandInteraction): Promise<void>;

    /**
     * Whether the guild gets the command at all (default: yes). A command behind a feature flag is registered only
     * where the flag is on, so archives that have not turned it on see nothing new (decision 103).
     */
    isAvailable?(guildHolder: GuildHolder): boolean;

    /**
     * Autocomplete handler for the command.
     */
    autocomplete?(guildHolder: GuildHolder, interaction: AutocompleteInteraction): Promise<void>;
}
