import { bare, codec } from "../components/CustomIds.js";

/**
 * The submission agent's custom ids (plan §16.7, prefix `ag-`). Kept apart from the components so the panel section
 * can draw its button without loading them.
 */

export type PendingActionArgs = { confirm: boolean; id: string };

export type AiEditDecisionArgs = { accept: boolean; key: string };

export const AgentIds = {
    /** The panel's "Pending (n)": the changes waiting for the presser. */
    pendingList: codec<void | number>("ag-pending", value => typeof value === "number" ? [String(value)] : [],
        args => !args.length ? undefined : /^\d{1,6}$/.test(args[0]) ? Number(args[0]) : null),
    /** Confirm or Discard one pending change. */
    pendingAction: codec<PendingActionArgs>("ag-pa",
        value => [value.confirm ? "c" : "d", value.id],
        args => args.length >= 2 && (args[0] === "c" || args[0] === "d") ? { confirm: args[0] === "c", id: args[1] } : null),
    /** The "Ask AI to edit" instruction modal. */
    aiEditModal: bare("ag-edit"),
    /** Accept or Discard an AI edit's preview; the key names the proposal in the temp store. */
    aiEditDecision: codec<AiEditDecisionArgs>("ag-ea",
        value => [value.accept ? "a" : "d", value.key],
        args => args.length >= 2 && (args[0] === "a" || args[0] === "d") ? { accept: args[0] === "a", key: args[1] } : null),
} as const;
