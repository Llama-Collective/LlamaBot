import { RevisionEmbed } from "../embed/RevisionEmbed.js";
import type { GuildHolder } from "../GuildHolder.js";
import { Reference, tagReferencesInSubmissionRecords } from "../utils/ReferenceUtils.js";

/**
 * /debug updaterevisions: retags the references of every submission's current revision (oldest first, each from
 * its parent's) and redraws every revision's messages. Archived threads are opened for it and closed again.
 */
export async function refreshAllRevisions(guildHolder: GuildHolder): Promise<{ submissionsTouched: number; revisionsUpdated: number; errors: number }> {
    const submissionIds = await guildHolder.getSubmissionsManager().getSubmissionsList();
    let submissionsTouched = 0;
    let revisionsUpdated = 0;
    let errors = 0;

    for (const submissionId of submissionIds) {
        const submission = await guildHolder.getSubmissionsManager().getSubmission(submissionId);
        if (!submission) {
            errors++;
            continue;
        }

        const revisionRefs = submission.getRevisionsManager().getRevisionsList();
        if (revisionRefs.length === 0) {
            continue;
        }

        const channel = await submission.getSubmissionChannel(true);
        if (!channel) {
            errors++;
            continue;
        }

        const shouldRearchive = channel.isThread() && channel.archived;
        if (shouldRearchive) {
            await channel.setArchived(false).catch(() => null);
        }

        const retaggedRefs = new Map<string, Reference[]>();
        const revisions = await Promise.all(revisionRefs.map(async ref => {
            const revision = await submission.getRevisionsManager().getRevisionById(ref.id);
            return { ref, revision };
        }));

        revisions.sort((a, b) => {
            const aTime = a.revision?.timestamp || 0;
            const bTime = b.revision?.timestamp || 0;
            return aTime - bTime;
        });

        for (const { ref, revision } of revisions) {
            if (!revision) {
                errors++;
                continue;
            }

            if (ref.isCurrent) {

                const parentRefs = revision.parentRevision
                    ? (retaggedRefs.get(revision.parentRevision) || (await submission.getRevisionsManager().getRevisionById(revision.parentRevision))?.references || [])
                    : [];

                let newReferences = revision.references || [];
                try {
                    const previousRefs = [...parentRefs, ...newReferences];
                    newReferences = await tagReferencesInSubmissionRecords(revision.records, previousRefs, guildHolder, submission.getId());
                } catch (e: any) {
                    console.error(`Failed to retag references for revision ${revision.id}:`, e);
                    errors++;
                    continue;
                }

                revision.references = newReferences;
                retaggedRefs.set(revision.id, newReferences);
            }

            await submission.getRevisionsManager().updateRevision(revision);

            const messages = await Promise.all(revision.messageIds.map(async (messageId) => {
                return await channel.messages.fetch(messageId);
            })).catch(() => null);
            if (!messages) {
                errors++;
                continue;
            }

            try {
                await RevisionEmbed.editRevisionMessages(messages, submission, revision, ref.isCurrent);
                revisionsUpdated++;
            } catch (e: any) {
                console.error(`Failed to update revision messages for ${revision.id}:`, e);
                errors++;
            }
        }

        submissionsTouched++;

        if (shouldRearchive) {
            await channel.setArchived(true).catch(() => null);
        }
    }

    return { submissionsTouched, revisionsUpdated, errors };
}
