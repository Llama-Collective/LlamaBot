import type { Snowflake } from "discord.js";
import { bare, codec, one } from "../../components/CustomIds.js";

/** Legacy controls remain decodable so their handlers can link to the live draft. */
export type DiffAgainst = "parent" | "current";

export type PanelDiffArgs = { revisionId: Snowflake; against: DiffAgainst };

/** Custom ids of the panel's own components (plan §16.7, flag `panel`), all with the `p-` prefix. */
export const PanelIds = {
    editButton: bare("p-edit"), // Older Post tools messages.
    editText: bare("p-edit-text"),
    viewButton: bare("p-view"),
    historyButton: bare("p-history"),
    sinceButton: bare("p-since"),
    /** A revision's diff with its parent (`p`) or with the current revision (`c`). */
    diffButton: codec<PanelDiffArgs>("p-diff",
        value => [value.revisionId, value.against === "parent" ? "p" : "c"],
        args => args.length >= 2 && (args[1] === "p" || args[1] === "c") ? { revisionId: args[0], against: args[1] === "p" ? "parent" : "current" } : null),
    /** Legacy id only. Never restore a previous copy. */
    restoreButton: one("p-restore"),
    editMenu: bare("p-edit-menu"),
    historyMenu: bare("p-history-menu"),
} as const;
