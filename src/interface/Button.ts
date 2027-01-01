import { ButtonBuilder, ButtonInteraction } from "discord.js";
import { GuildHolder } from "../GuildHolder.js";
import type { CustomIdCodec } from "../components/CustomIds.js";

/**
 * Button interface for defining discord.js button components.
 */
export interface Button<T = any> {
    /** This control can target a different submission and acquires the target queue itself. */
    readonly queuesTarget?: boolean;

    /**
     * Returns the custom ID for the button.
     */
    getID(): string;

    /**
     * Writes and reads the button's custom id (components/CustomIds.ts). Interactions are dispatched through it.
     */
    readonly customId: CustomIdCodec<T>;

    /**
     * Returns the button builder
     */
    getBuilder(...args: any[]): Promise<ButtonBuilder> | ButtonBuilder;

    /**
     * Executes the button action with the arguments its custom id carries.
     */
    execute(guildHolder: GuildHolder, interaction: ButtonInteraction, args: T): Promise<void>;
}
