import { ModalBuilder, ModalSubmitInteraction } from "discord.js";
import { GuildHolder } from "../GuildHolder.js";
import type { CustomIdCodec } from "../components/CustomIds.js";

/**
 * Button interface for defining discord.js select modal components.
 */
export interface Modal<T = any> {
    /** Long-running previews manage their own target and must not block a submission queue. */
    readonly queuesTarget?: boolean;

    /**
     * Returns the custom ID for the modal.
     */
    getID(): string;

    /**
     * Writes and reads the modal's custom id (components/CustomIds.ts). Interactions are dispatched through it.
     */
    readonly customId: CustomIdCodec<T>;

    /**
     * Returns the modal builder
     */
    getBuilder(...args: any[]): Promise<ModalBuilder> | ModalBuilder;

    /**
     * Executes the modal action with the arguments its custom id carries.
     */
    execute(guildHolder: GuildHolder, interaction: ModalSubmitInteraction, args: T): Promise<void>;
}
