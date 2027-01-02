import { detached, Job, JobStopped } from "../staff/Jobs.js";
import { SubmissionStatus } from "../submissions/SubmissionStatus.js";
/**
 * The bot's end of publishing a tested Crea session (M5.4): after an entry is published, the editor's confirmed copy
 * is fetched from Crea and committed beside it, in the background. See CreaPublish.ts.
 */
import type { GuildHolder } from "../GuildHolder.js";
import type { Submission } from "../submissions/Submission.js";
import { SubmissionConfigs } from "../submissions/SubmissionConfigs.js";
import { GuildConfigs } from "../config/GuildConfigs.js";
import { safeJoinPath } from "../utils/SafePath.js";
import { enabledCreaFeatures } from "./CreaFeatures.js";
import { refreshPublishedTesting } from "./PublishedTesting.js";
import { copyToArchive, CREA_TRANSPORT, trackedTransport, type CopyRepository, type CreaTransport } from "./CreaPublish.js";

/** Whether the archive publishes tested Crea sessions (decision 103) and this bot can sign for it. */
export function publishesToCrea(guildHolder: GuildHolder): boolean {
    return enabledCreaFeatures(guildHolder.getConfigManager().getConfig(GuildConfigs.CREA_FEATURES)).includes("publishToCrea")
        && guildHolder.getBot().getCreaGrantKey() !== null;
}

/** The archive repository as the copy needs it: its lock, a submission's entry folder, and a commit. */
export function copyRepositoryOf(guildHolder: GuildHolder): CopyRepository {
    const repository = guildHolder.getRepositoryManager();
    return {
        withLock: work => repository.withRepoLock(work),
        entryOf: async submission => {
            const found = await repository.findEntryBySubmissionId(submission);
            if (found === null) return null;
            return { folder: safeJoinPath(found.channel.getFolderPath(), found.entryRef.path), code: found.entryRef.code };
        },
        commitAndPush: (message, paths) => repository.commitAndPush(message, paths),
    };
}

const copies = new WeakMap<GuildHolder, Map<string, Job>>();
export type CopyResult = "linked" | "published" | "unavailable" | "unpublished" | "cancelled";

/**
 * After a publish (or republish), commit the confirmed Crea copy when the archive turned it on and an editor confirmed
 * one. Runs in the background; returns at once. Without a confirmation nothing is copied: an editor may confirm later
 * (`/crea publish`), which copies then.
 */
export function copyCreaSessionLater(guildHolder: GuildHolder, submission: Submission, transport: CreaTransport = CREA_TRANSPORT, expected?: string): Promise<CopyResult> | undefined {
    if (!publishesToCrea(guildHolder)) return;
    const choice = submission.getConfigManager().getConfig(SubmissionConfigs.CREA_PUBLISH);
    const key = guildHolder.getBot().getCreaGrantKey();
    if (choice === null || key === null) return;
    const target = { archive: guildHolder.getGuild().id, submission: submission.getId(), key, expected };
    const id = submission.getId();
    const pending = copies.get(guildHolder) ?? new Map<string, Job>();
    copies.set(guildHolder, pending);
    pending.get(id)?.stop();
    const job = new Job(guildHolder, { kind: "Crea archive copy", channel: id, owner: choice.by });
    pending.set(id, job);
    const repository = copyRepositoryOf(guildHolder);
    let committed = false;
    const checked: CopyRepository = {
        ...repository,
        commitAndPush: async (message, paths) => {
            const result = await repository.commitAndPush(message, paths);
            committed = true;
            return result;
        },
        withLock: work => repository.withLock(async () => {
            job.progress("Saving the Crea copy");
            const live = guildHolder.getSubmissionsManager().cachedSubmission(id) ?? submission;
            const config = live.getConfigManager();
            if (!publishesToCrea(guildHolder) || config.getConfig(SubmissionConfigs.STATUS) !== SubmissionStatus.ACCEPTED ||
                JSON.stringify(config.getConfig(SubmissionConfigs.CREA_PUBLISH)) !== JSON.stringify(choice)) {
                job.stop();
                throw new JobStopped();
            }
            return job.commit(work);
        }),
    };
    return detached(() => job.run<CopyResult>(async () => {
        job.progress("Waiting for export · stopping cancels the bot copy only");
        const outcome = await copyToArchive(trackedTransport(transport, job), target, choice, checked);
        let status: CopyResult = "unavailable";
        if (committed && guildHolder.getRepositoryManager().getLastPushError()) status = "unpublished";
        else if (committed) {
            const current = guildHolder.getSubmissionsManager().cachedSubmission(id) ?? submission;
            const linked = await refreshPublishedTesting(current).catch(() => console.warn(`Submission ${id}: couldn't update the archived Testing section.`));
            status = linked ? "linked" : "published";
        }
        job.finish(status === "linked" || status === "published" ? "completed" : "failed");
        console.log(`Submission ${id}: ${outcome}`);
        return status;
    })).catch((error): CopyResult => {
        job.finish("failed");
        if (error instanceof JobStopped) return "cancelled";
        console.warn(`Submission ${id}: the Crea copy failed.`, error);
        return "unavailable";
    }).finally(() => {
        if (pending.get(id) === job) pending.delete(id);
    });
}
