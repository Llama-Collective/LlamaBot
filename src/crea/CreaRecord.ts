import type { KeyObject } from "node:crypto";
import type { GuildHolder } from "../GuildHolder.js";
import { SubmissionConfigs } from "../submissions/SubmissionConfigs.js";
import { CREA_APP_URL, sendToCrea } from "./CreaClient.js";
import { signMessage } from "./CreaGrant.js";
import { refreshTestingCredits } from "./TestingCredits.js";

/**
 * A SUBMISSION'S PUBLIC TESTING RECORD ON CREA (plans/CREA_LLAMABOT_DEVICE_TESTING_2026-12-17.md §16.5, M4): Crea
 * keeps it; the bot only learns its unlisted id and a short summary, by asking (signed `m1` `record` message), and
 * shows them on the panel: a Tests button and one line, edited in place, never posted in the thread (decision 31).
 */
export type CreaRecordState = {
    /** The record's unlisted id (128 random bits, base64url). */
    readonly id: string;
    readonly people: number;
    readonly conversations: number;
    /** Epoch ms of the last public event, or null. */
    readonly lastActivity: number | null;
};

const RECORD_ID = /^[A-Za-z0-9_-]{22}$/;

/** The record page for an id. */
export function recordLink(id: string): string {
    return `${CREA_APP_URL.replace(/\/*$/, "/")}record/?r=${encodeURIComponent(id)}`;
}

/** Crea's answer to a `record` message, or null when it is not one. */
export function recordStateOf(answer: unknown): CreaRecordState | null {
    if (typeof answer !== "object" || answer === null) return null;
    const { recordId, summary } = answer as { recordId?: unknown; summary?: unknown };
    if (typeof recordId !== "string" || !RECORD_ID.test(recordId) || typeof summary !== "object" || summary === null) return null;
    const { people, conversations, lastActivity } = summary as { people?: unknown; conversations?: unknown; lastActivity?: unknown };
    if (!Number.isSafeInteger(people) || !Number.isSafeInteger(conversations)) return null;
    if (lastActivity !== null && !Number.isSafeInteger(lastActivity)) return null;
    return { id: recordId, people: people as number, conversations: conversations as number, lastActivity: lastActivity as number | null };
}

/** Whether two states would show the same panel. */
export function sameRecordState(a: CreaRecordState | null, b: CreaRecordState | null): boolean {
    return a === b || (a !== null && b !== null && a.id === b.id && a.people === b.people && a.conversations === b.conversations && a.lastActivity === b.lastActivity);
}

/** Asks Crea for the submission's record id and summary (Crea mints the id on first use). */
export async function fetchCreaRecord(archive: string, submission: string, key: KeyObject): Promise<CreaRecordState> {
    const state = recordStateOf(await sendToCrea(signMessage({ archive, kind: "record", submission }, key)));
    if (state === null) throw new Error("Crea's record answer was not understood");
    return state;
}

/** When to look again after someone pressed Test with Crea: soon, then while they are likely still working. */
export const RECORD_REFRESH_DELAYS_MS: readonly number[] = [2 * 60_000, 10 * 60_000, 30 * 60_000];

/**
 * Reads the record now and stores it on the submission; when what the panel shows changed, the panel is edited in
 * place. Never throws: Crea being down leaves the panel as it was (§4).
 */
export async function refreshCreaRecord(guildHolder: GuildHolder, submissionId: string): Promise<void> {
    const key = guildHolder.getBot().getCreaGrantKey();
    if (key === null) return;
    try {
        const state = await fetchCreaRecord(guildHolder.getGuild().id, submissionId, key);
        const submission = await guildHolder.getSubmissionsManager().getSubmission(submissionId);
        if (submission === null) return;
        void refreshTestingCredits(submission);
        await submission.run(async () => {
            const configs = submission.getConfigManager();
            if (sameRecordState(configs.getConfig(SubmissionConfigs.CREA_RECORD), state)) return;
            configs.setConfig(SubmissionConfigs.CREA_RECORD, state);
            await submission.statusUpdated();
        });
    } catch (error) {
        console.warn(`Could not read the Crea record of submission ${submissionId}: ${error instanceof Error ? error.message : String(error)}`);
    }
}

/** Refreshes the record at each of `RECORD_REFRESH_DELAYS_MS` (timers that never keep the process alive). */
export function refreshCreaRecordLater(guildHolder: GuildHolder, submissionId: string): void {
    for (const delay of RECORD_REFRESH_DELAYS_MS) setTimeout(() => { void refreshCreaRecord(guildHolder, submissionId); }, delay).unref();
}
