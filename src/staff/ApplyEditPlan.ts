import type { GuildMember } from "discord.js";
import type { Config } from "../config/ConfigManager.js";
import { reviewStarted, saveReviewChange } from "../review/ReviewChange.js";
import { RevisionType } from "../submissions/Revision.js";
import { saveDraft } from "../submissions/RevisionPosting.js";
import { SubmissionConfigs as C } from "../submissions/SubmissionConfigs.js";
import type { ReviewedMedia } from "../submissions/SubmissionMedia.js";
import type { ReviewChange } from "../submissions/SubmissionState.js";
import { tagReferencesInAcknowledgements, tagReferencesInSubmissionRecords } from "../utils/ReferenceUtils.js";
import { RequestError, type Task } from "./Actions.js";
import { updateEvidence } from "./DraftUpdate.js";
import { validateDestination, type EditPlan } from "./EditPlan.js";
import { lists, materializeFiles } from "./EditUploads.js";
import { prepareTarget } from "./Operations.js";
import { basis, type Target } from "./Target.js";

const changed = "The submission changed. Ask for a fresh preview before applying.";
type Subject = ReviewChange["subject"];

function receipt(plan: EditPlan) {
    const fields: Subject[] = [];
    if (plan.text) fields.push("Draft");
    if (plan.title) fields.push("Title");
    if (plan.authors) fields.push("Credits");
    if (plan.channel) fields.push("Channel");
    if (plan.tags) fields.push("Tags");
    if (plan.attachments) fields.push("Files");
    if (plan.images) fields.push("Images");
    if (!fields.length) throw new RequestError("There are no changes to apply.");
    const names = fields.map(field => field === "Draft" ? "draft text" : field.toLowerCase());
    return { subject: fields[0], summary: "updated the " + new Intl.ListFormat("en").format(names) };
}

/** Operates inside the target queue. No network I/O or model output can select a file
 * during commit. The preview supplies IDs and the exact source supplies fresh bytes. */
export async function applyEditPlan(
    target: Target, member: GuildMember, task: Task, plan: EditPlan, verify: () => Promise<Target>
) {
    const { submission } = target;
    const config = submission.getConfigManager();
    const expected = basis(submission);
    const holder = submission.getGuildHolder();
    const by = member.id;
    const notice = receipt(plan);
    const source = task.draftUpdate?.source;
    const evidence = await updateEvidence(target, source);
    const selected: ReviewedMedia = {};
    for (const list of lists) {
        const choices = plan[list];
        if (choices) selected[list] = materializeFiles(submission, list, evidence?.uploads ?? [], choices);
    }
    const text = plan.text;
    const base = text && await submission.getRevisionsManager().getRevisionById(text.base);
    if (text && (!base || text.base !== base.id)) throw new RequestError(changed);
    const references = text && base
        ? await tagReferencesInSubmissionRecords(text.records, base.references ?? [], holder, submission.getId())
            .catch(() => base.references ?? [])
        : [];
    const acknowledgements = plan.authors && await tagReferencesInAcknowledgements(
        plan.authors, config.getConfig(C.AUTHORS_REFERENCES), holder, submission.getId()
    );
    const save = async (ready: ReviewedMedia) => {
        const fresh = await verify();
        if (fresh.submission !== submission) throw new RequestError(changed);
        await prepareTarget(task, fresh, member);
        await validateDestination(fresh, plan);
        await updateEvidence(fresh, source);
        if (basis(submission) !== expected) throw new RequestError(changed);
        const previousTitle = fresh.channel.name;
        let renamed = false;
        const install = () => {
            if (basis(submission) !== expected) throw new RequestError(changed);
            const undo: (() => void)[] = [];
            function set<T>(key: Config<T>, value: T | undefined) {
                if (value === undefined) return;
                const before = config.getConfig(key);
                const had = config.isConfigSet(key);
                undo.push(() => had ? config.setConfig(key, before) : config.deleteConfig(key));
                config.setConfig(key, value);
            }
            const rollback = () => { for (const revert of undo.reverse()) revert(); };
            try {
                set(C.NAME, plan.title);
                set(C.AUTHORS, plan.authors);
                set(C.AUTHORS_REFERENCES, acknowledgements);
                set(C.ARCHIVE_CHANNEL_ID, plan.channel);
                set(C.TAGS, plan.tags);
                set(C.IMAGES, ready.images);
                set(C.ATTACHMENTS, ready.attachments);
                return rollback;
            } catch (error) {
                rollback();
                throw error;
            }
        };
        try {
            if (plan.title && previousTitle !== plan.title) {
                if (previousTitle !== config.getConfig(C.NAME)) throw new RequestError(changed);
                const thread = await fresh.channel.setName(plan.title, "Submission title approved by " + by);
                renamed = true;
                if (thread.name !== plan.title) throw new RequestError("Discord did not accept that title.");
            }
            if (text) {
                const mixed = Object.keys(plan).some(key => key !== "text");
                await saveDraft(submission, {
                    type: RevisionType.LLM, timestamp: Date.now(), parentRevision: text.base,
                    records: text.records, styles: text.styles, references,
                }, { by, source: "ai-edit", summary: notice.summary },
                mixed ? { title: plan.title, authors: plan.authors, install, summary: notice.summary } : undefined);
            } else {
                const rollback = install();
                try { await submission.save(true); } catch (error) { rollback(); throw error; }
            }
        } catch (error) {
            if (renamed) {
                const restored = await fresh.channel.setName(previousTitle, "Restore title after interrupted save").catch(() => null);
                if (!restored || restored.name !== previousTitle)
                    throw new RequestError("The save failed and Discord couldn’t restore the thread title. Check the title before retrying.");
            }
            throw error;
        }
    };
    if (plan.images || plan.attachments) await submission.withReviewedMedia(selected, save);
    else await save({});
    // The edit is durable. A notice or panel failure must never roll it back or repeat it.
    let refreshed = true;
    if (!text) {
        if (reviewStarted(submission))
            await saveReviewChange(submission, { ...notice, by }).catch(() => { refreshed = false; });
        if (plan.title || plan.authors) await submission.refreshDraft().catch(() => { refreshed = false; });
    }
    await submission.statusUpdated().catch(() => { refreshed = false; });
    if (plan.channel || plan.tags || plan.authors || plan.images || plan.attachments)
        void submission.checkReview().catch(() => console.warn("Could not recheck a submission after a staff edit."));
    return "Applied changes to <#" + target.channel.id + ">. Nothing was published." +
        (refreshed ? "" : " The changes were saved, but part of the Discord display could not refresh.");
}
