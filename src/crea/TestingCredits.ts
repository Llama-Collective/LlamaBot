import { GuildConfigs } from "../config/GuildConfigs.js";
import type { GuildHolder } from "../GuildHolder.js";
import type { Submission } from "../submissions/Submission.js";
import { SubmissionConfigs as C } from "../submissions/SubmissionConfigs.js";
import { SubmissionStatus } from "../submissions/SubmissionStatus.js";
import { sendToCrea } from "./CreaClient.js";
import { enabledCreaFeatures } from "./CreaFeatures.js";
import { signMessage } from "./CreaGrant.js";

/** Crea owns the ledger. Never persist amounts in a draft, post, grant or submission config. */
export type TestingCredits =
    | { state: "open"; submission: number; archive: number }
    | { state: "frozen" | "closed" | "disabled" };

export function testingEnabled(holder: GuildHolder): boolean {
    return enabledCreaFeatures(holder.getConfigManager().getConfig(GuildConfigs.CREA_FEATURES)).includes("testWithCrea")
        && !!holder.getBot().getCreaGrantKey();
}

export function creditsOf(answer: unknown): TestingCredits | null {
    if (!answer || typeof answer !== "object") return null;
    const { state, submission, archive } = answer as Record<string, unknown>;
    if (state === "frozen" || state === "closed" || state === "disabled") return { state };
    const amount = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n) && n >= 0 && n <= Number.MAX_SAFE_INTEGER;
    if (state !== "open" || !amount(submission) || !amount(archive) || submission > archive) return null;
    return { state, submission, archive };
}

/** Only a private staff screen may show the archive-wide allowance. */
export function creditLine(credits: TestingCredits | null | undefined, audience: "public" | "participant" | "staff"): string {
    if (credits === undefined) return "";
    const prefix = audience === "public" ? "Crea testing · " : "";
    if (!credits) return prefix + "AI credit balance unavailable";
    if (credits.state !== "open") {
        if (credits.state === "frozen") return prefix + "AI spending paused";
        if (credits.state === "closed") return prefix + "Testing closed";
        return prefix + "No AI budget configured";
    }
    const staff = audience === "staff";
    const n = staff ? credits.archive : credits.submission;
    const amount = n.toLocaleString("en-US", { maximumFractionDigits: 2 });
    return prefix + `${amount} AI credit${n === 1 ? "" : "s"} left ${staff ? "in this archive" : "for this submission"}`;
}

type Entry = {
    value?: TestingCredits | null;
    until: number;
    pending?: Promise<TestingCredits | null | undefined>;
};
const caches = new WeakMap<GuildHolder, Map<string, Entry>>();
const snowflake = /^\d{17,20}$/;

export function cachedTestingCredits(submission: Submission): TestingCredits | null | undefined {
    const entry = caches.get(submission.getGuildHolder())?.get(submission.getId());
    return entry?.value;
}

/** Coalesce panel renders and clicks. The first Discord response never waits for the network.
 * A staff adjustment supersedes any lookup started before Crea applied the change. */
export function refreshTestingCredits(submission: Submission, force = false): Promise<TestingCredits | null | undefined> {
    const holder = submission.getGuildHolder();
    if (!testingEnabled(holder) || submission.getConfigManager().getConfig(C.STATUS) === SubmissionStatus.REJECTED
        || !submission.getRevisionsManager().getCurrentRevision()) return Promise.resolve(undefined);
    const archive = holder.getGuildId(), id = submission.getId(), key = holder.getBot().getCreaGrantKey();
    if (key?.asymmetricKeyType !== "ed25519" || !snowflake.test(archive) || !snowflake.test(id)) return Promise.resolve(undefined);
    const cache = caches.get(holder) ?? new Map<string, Entry>();
    caches.set(holder, cache);
    const previous = cache.get(id);
    if (!force && previous?.pending) return previous.pending;
    if (!force && previous && previous.until > Date.now()) return Promise.resolve(previous.value);
    const entry: Entry = { until: 0, value: force ? undefined : previous?.value };
    cache.delete(id);
    if (cache.size >= 256) cache.delete(cache.keys().next().value!);
    cache.set(id, entry);
    entry.pending = (async () => {
        let value: TestingCredits | null;
        try {
            value = creditsOf(await sendToCrea(signMessage({ archive, kind: "balance", submission: id }, key), 1500));
        } catch {
            value = null;
        }
        if (cache.get(id) !== entry) return cache.get(id)?.value;
        entry.value = value;
        entry.until = Date.now() + (value ? 30_000 : 10_000);
        entry.pending = undefined;
        const text = creditLine(value, "public");
        if (text !== creditLine(previous?.value, "public") && submission.getConfigManager().getConfig(C.STATUS_MESSAGE_ID)) {
            void import("../submissions/sections/LastLooked.js").then(({ schedulePanelRedraw }) => {
                schedulePanelRedraw(submission, (message) =>
                    cache.get(id) === entry && message.author.id === message.client.user.id &&
                    message.embeds[0]?.footer?.text !== text && testingEnabled(holder) &&
                    submission.getConfigManager().getConfig(C.STATUS) !== SubmissionStatus.REJECTED
                );
            }).catch(() => console.warn("Could not refresh the Crea credit line."));
        }
        return value;
    })();
    return entry.pending;
}
