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
import { copyToArchive, CREA_TRANSPORT, type CopyRepository, type CreaTransport } from "./CreaPublish.js";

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

/**
 * After a publish (or republish), commit the confirmed Crea copy when the archive turned it on and an editor confirmed
 * one. Runs in the background; returns at once. Without a confirmation nothing is copied: an editor may confirm later
 * (`/crea publish`), which copies then.
 */
export function copyCreaSessionLater(guildHolder: GuildHolder, submission: Submission, transport: CreaTransport = CREA_TRANSPORT): void {
    if (!publishesToCrea(guildHolder)) return;
    const choice = submission.getConfigManager().getConfig(SubmissionConfigs.CREA_PUBLISH);
    const key = guildHolder.getBot().getCreaGrantKey();
    if (choice === null || key === null) return;
    const target = { archive: guildHolder.getGuild().id, submission: submission.getId(), key };
    void copyToArchive(transport, target, choice, copyRepositoryOf(guildHolder))
        .then(outcome => console.log(`Submission ${submission.getId()}: ${outcome}`))
        .catch(error => console.warn(`Submission ${submission.getId()}: the Crea copy failed:`, error));
}
