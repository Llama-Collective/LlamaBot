import { Snowflake } from "discord.js";

/**
 * Submissions whose archive post the bot is changing itself: Discord events for their posts (messages, thread
 * updates and deletes) are ignored meanwhile, so the bot does not react to its own edits.
 */
export class IgnoredUpdates {
    private ids: Snowflake[] = [];

    add(id: Snowflake): void {
        if (!this.ids.includes(id)) {
            this.ids.push(id);
        }
    }

    remove(id: Snowflake): void {
        const index = this.ids.indexOf(id);
        if (index !== -1) {
            this.ids.splice(index, 1);
        }
    }

    has(id: Snowflake): boolean {
        return this.ids.includes(id);
    }
}
