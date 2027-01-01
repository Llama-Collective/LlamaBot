import { withOpenThread } from "../guild/ThreadArchive.js";
import { currentJob } from "../staff/Jobs.js";
import type { GuildHolder } from "../GuildHolder.js";
import { refreshDraft } from "../submissions/RevisionPosting.js";
import { tagReferencesInSubmissionRecords } from "../utils/ReferenceUtils.js";

/** /debug updatedrafts retags and redraws the one active draft in each submission. */
export async function refreshAllDrafts(guildHolder: GuildHolder) {
    const manager = guildHolder.getSubmissionsManager();
    let submissionsTouched = 0;
    let draftsUpdated = 0;
    let errors = 0;
    const ids = await manager.getSubmissionsList();
    for (const [index, id] of ids.entries()) {
        currentJob(guildHolder)?.progress("Refreshing active drafts", index, ids.length);
        try {
            const submission = await manager.getSubmission(id);
            if (!submission) { errors++; continue; }
            if (!submission.getRevisionsManager().getCurrentRevision()) continue;
            const channel = await submission.getSubmissionChannel(true);
            if (!channel) { errors++; continue; }
            submissionsTouched++;
            await withOpenThread(channel, () => refreshDraft(submission, draft =>
                tagReferencesInSubmissionRecords(draft.records, draft.references, guildHolder, id)));
            draftsUpdated++;
        } catch (error) {
            currentJob(guildHolder)?.checkpoint();
            console.error(`Could not refresh the draft in ${id}:`, error);
            errors++;
        }
    }
    return { submissionsTouched, draftsUpdated, errors };
}
