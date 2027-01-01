import type { Snowflake } from "discord.js";
import { onFreshSubmission } from "../agent/PendingStore.js";
import { isFeatureOn } from "../features/Features.js";
import { markBoardDirty } from "../review/BoardMessage.js";
import { addSuggestion, registerSuggestionKind } from "../review/Suggestions.js";
import type { Revision } from "../submissions/Revision.js";
import type { Submission } from "../submissions/Submission.js";
import { SubmissionConfigs } from "../submissions/SubmissionConfigs.js";
import { onRevisionPosted } from "../submissions/SubmissionHooks.js";
import type { EntryRelationKind, StaffSuggestion } from "../submissions/SubmissionState.js";
import { RELATION_LABEL, relationMentions, type RelationMention } from "./EntryHealth.js";
import { recordsText } from "./VersionRange.js";

/** A revision may finish loading its references after a later revision was posted. Only propose for the current one. */
export async function suggestRelations(submission: Submission, revision: Revision, similar: readonly RelationMention[] = []): Promise<void> {
    const holder = submission.getGuildHolder();
    if (!isFeatureOn(holder, "archiveHealth")) return;
    const index = await holder.getDictionaryManager().getArchiveIndex();
    const own = submission.getConfigManager().getConfig(SubmissionConfigs.RESERVED_CODES);
    const mentions = relationMentions(recordsText(revision.records), new Set(index.codeToId.keys()), own);
    const candidates = new Map<string, RelationMention>();
    for (const mention of [...mentions, ...similar]) {
        const id = index.codeToId.get(mention.code);
        if (!id || id === submission.getId()) continue;
        const entry = index.idToData.get(id);
        if (entry && !candidates.has(entry.code)) candidates.set(entry.code, { ...mention, code: entry.code });
    }
    await onFreshSubmission(submission, async fresh => {
        if (!isFeatureOn(holder, "archiveHealth") || fresh.getRevisionsManager().getCurrentRevision()?.id !== revision.id) return;
        const config = fresh.getConfigManager();
        const confirmed = config.getConfig(SubmissionConfigs.RELATIONS);
        const previous = config.getConfig(SubmissionConfigs.STAFF_SUGGESTIONS);
        const retained = previous.filter(item => item.kind !== "relation" || item.state !== "open" || item.payload.revisionId === revision.id);
        let changed = retained.length !== previous.length;
        if (changed) config.setConfig(SubmissionConfigs.STAFF_SUGGESTIONS, retained);
        for (const { kind, code, sentence } of [...candidates.values()].slice(0, 8)) {
            if (confirmed.some(link => link.code === code)) continue;
            if (retained.some(item => item.kind === "relation" && item.payload.code === code && (item.state === "open" || item.payload.relation === kind))) continue;
            const added = addSuggestion(fresh, {
                kind: "relation", text: `${RELATION_LABEL[kind]} ${code}`,
                evidence: sentence, payload: { relation: kind, code, revisionId: revision.id },
            });
            if (added) changed = true;
        }
        if (changed) {
            await fresh.save();
            markBoardDirty(holder);
        }
    });
}

async function acceptRelation(submission: Submission, suggestion: StaffSuggestion, confirmedBy: Snowflake): Promise<void> {
    const holder = submission.getGuildHolder();
    if (!isFeatureOn(holder, "archiveHealth")) throw new Error("Archive health is turned off.");
    const { code, relation, revisionId } = suggestion.payload;
    if (!code || !relation || !Object.hasOwn(RELATION_LABEL, relation)) throw new Error("Unknown relation.");
    if (revisionId !== submission.getRevisionsManager().getCurrentRevision()?.id) throw new Error("The draft has changed. Review its current links.");
    const found = await holder.getRepositoryManager().getEntryByPostCode(code);
    if (!found || found.entry.getData().id === submission.getId()) throw new Error("The related post is no longer available.");
    const config = submission.getConfigManager();
    const relations = config.getConfig(SubmissionConfigs.RELATIONS);
    if (relations.some(item => item.code === code)) throw new Error("That post is already linked.");
    config.setConfig(SubmissionConfigs.RELATIONS, [...relations, { kind: relation as EntryRelationKind, code, confirmedBy, at: Date.now() }]);
}

registerSuggestionKind("relation", acceptRelation);
onRevisionPosted("archive-relations", (submission, revision) => suggestRelations(submission, revision));
