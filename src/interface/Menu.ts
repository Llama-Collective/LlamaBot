import { AnySelectMenuInteraction, BaseSelectMenuBuilder } from "discord.js";
import { GuildHolder } from "../GuildHolder.js";
import type { CustomIdCodec } from "../components/CustomIds.js";

/**
 * Button interface for defining discord.js select menu components.
 */
export interface Menu<T = any> {
    /** This control can target a different submission and acquires the target queue itself. */
    readonly queuesTarget?: boolean;

    /**
     * Returns the custom ID for the menu.
     */
    getID(): string;

    /**
     * Writes and reads the menu's custom id (components/CustomIds.ts). Interactions are dispatched through it.
     */
    readonly customId: CustomIdCodec<T>;

    /**
     * Returns the menu builder
     */
    getBuilder(...args: any[]): Promise<BaseSelectMenuBuilder<any>> | BaseSelectMenuBuilder<any>;

    /**
     * Executes the menu action with the arguments its custom id carries.
     */
    execute(guildHolder: GuildHolder, interaction: AnySelectMenuInteraction, args: T): Promise<void>;
}
