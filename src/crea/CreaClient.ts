/**
 * How the bot reaches Crea (plans/CREA_LLAMABOT_DEVICE_TESTING_2026-12-17.md §16.3). The services stay separate
 * (decision 41): nothing here ever blocks a Discord reply on Crea. A person's link is signed locally; what goes to
 * Crea (thread snapshots, staff actions) is a signed message sent in the background with a few retries.
 */
import type { KeyObject } from "crypto";
import { ChannelType, type AnyThreadChannel, type Interaction, type Message } from "discord.js";
import type { GuildHolder } from "../GuildHolder.js";
import type { Submission } from "../submissions/Submission.js";
import { isAdmin, isEditor, isEndorser, isAuthor, isModerator } from "../utils/Util.js";
import { signMessage, type GrantRole } from "./CreaGrant.js";

/** Where people open Crea: the beta key gets them past the gate (as "View in Crea" links do); the grant rides in the fragment, which never reaches a server. */
export const CREA_APP_URL = process.env.CREA_APP_URL || "https://crea.llamamc.org/";
const CREA_TEMP_KEY = "llamabot-beta";
/** Crea's API, for signed messages. */
export const CREA_API_URL = (process.env.CREA_API_URL || "https://capi.llamamc.org").replace(/\/+$/, "");

const MAX_THREAD_MESSAGES = 2000;
const MAX_THREAD_BYTES = 3 * 1024 * 1024;

/**
 * Who the person is to this submission, by the bot's existing checks (decision 3): admin > moderator > editor >
 * endorser > author. Anyone else may not test it with the shared budget.
 */
export function creaRole(interaction: Interaction, submission: Submission): GrantRole | null {
    const guildHolder = submission.getGuildHolder();
    if (isAdmin(interaction)) return "admin";
    if (isModerator(interaction)) return "moderator";
    if (isEditor(interaction, guildHolder)) return "editor";
    if (isEndorser(interaction, guildHolder)) return "endorser";
    if (isAuthor(interaction, submission)) return "author";
    return null;
}

/** Who may manage pools and block people from Discord (decision 50): editors, guild admins, the bot's sysadmin. */
export function canManageCrea(interaction: Interaction, guildHolder: GuildHolder): boolean {
    return isAdmin(interaction) || isEditor(interaction, guildHolder);
}

export function grantLink(token: string): string {
    const url = new URL(CREA_APP_URL);
    url.searchParams.set("temp_key", CREA_TEMP_KEY);
    url.hash = `grant=${token}`;
    return url.toString();
}

/** Posts one signed message to Crea. Throws with Crea's answer when it refuses. */
export async function sendToCrea(message: string, timeoutMs = 15_000): Promise<void> {
    const response = await fetch(`${CREA_API_URL}/grants/message`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ message }),
        signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) {
        let detail = "";
        try { detail = ((await response.json()) as { error?: string }).error ?? ""; } catch { /* not JSON */ }
        throw new Error(`Crea answered ${response.status}${detail ? `: ${detail}` : ""}`);
    }
}

/** Sends in the background, retrying a few times (a refusal other than a 5xx or 429 is final). Never throws. */
export function sendToCreaLater(build: () => string, what: string): void {
    void (async () => {
        for (let attempt = 0; attempt < 4; attempt++) {
            try {
                await sendToCrea(build());
                return;
            } catch (error: any) {
                const status = Number(/answered (\d+)/.exec(String(error?.message))?.[1] ?? 0);
                if (status !== 0 && status < 500 && status !== 429) {
                    console.warn(`Crea refused ${what}: ${error.message}`);
                    return;
                }
                await new Promise(resolve => setTimeout(resolve, 2000 * 3 ** attempt));
            }
        }
        console.warn(`Crea did not take ${what} after 4 attempts`);
    })();
}

function threadMessage(message: Message) {
    return {
        id: message.id,
        author: message.author.id,
        name: (message.member?.displayName || message.author.displayName || message.author.username || "Unknown").slice(0, 64),
        at: message.createdTimestamp,
        text: message.content.slice(0, 8000),
        attachments: [...message.attachments.values()].slice(0, 25).map(attachment => attachment.name.slice(0, 200)),
        edited: message.editedTimestamp !== null,
    };
}

/**
 * The thread up to now, oldest first, without the bot's own messages (decision 56): what the person's session may
 * read. Past the size Crea takes, the oldest messages are left out.
 */
export async function threadSnapshot(channel: AnyThreadChannel): Promise<ReturnType<typeof threadMessage>[]> {
    if (channel.type !== ChannelType.PublicThread && channel.type !== ChannelType.PrivateThread && channel.type !== ChannelType.AnnouncementThread) return [];
    const newestFirst: ReturnType<typeof threadMessage>[] = [];
    let before: string | undefined;
    let bytes = 0;
    while (newestFirst.length < MAX_THREAD_MESSAGES) {
        const page = await channel.messages.fetch({ limit: 100, ...(before ? { before } : {}) });
        if (page.size === 0) break;
        for (const message of page.values()) {
            before = message.id;
            if (message.author.bot || message.system) continue;
            const entry = threadMessage(message);
            bytes += JSON.stringify(entry).length;
            if (bytes > MAX_THREAD_BYTES || newestFirst.length >= MAX_THREAD_MESSAGES) return newestFirst.reverse();
            newestFirst.push(entry);
        }
        if (page.size < 100) break;
    }
    return newestFirst.reverse();
}

/** Uploads the thread as of a button press, for the grant it came with. */
export function sendThreadSnapshot(channel: AnyThreadChannel, archive: string, submission: string, grantJti: string, cutoff: number, key: KeyObject): void {
    void (async () => {
        let messages: Awaited<ReturnType<typeof threadSnapshot>>;
        try {
            messages = await threadSnapshot(channel);
        } catch (error: any) {
            console.warn(`Could not read thread ${submission} for Crea: ${error?.message ?? error}`);
            return;
        }
        sendToCreaLater(() => signMessage({ archive, kind: "thread", submission, grant: grantJti, cutoff, messages }, key), `the thread of ${submission}`);
    })();
}
