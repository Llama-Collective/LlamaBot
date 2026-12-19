import { z } from "zod";
import { isFeatureOn } from "../features/Features.js";
import { readGuides } from "../guides/GuideStore.js";
import { entryVersionRange } from "../health/VersionRange.js";
import { sessionFileText } from "../crea/SessionAttachment.js";
import { suggestRelations } from "../health/Relations.js";
import type { Revision } from "../submissions/Revision.js";
import type { Submission } from "../submissions/Submission.js";
import { SubmissionConfigs } from "../submissions/SubmissionConfigs.js";
import { onRevisionPosted } from "../submissions/SubmissionHooks.js";
import { postToMarkdown } from "../utils/MarkdownUtils.js";
import { runAgent } from "./Agent.js";
import { schemaForModel } from "./EditJob.js";
import { onFreshSubmission } from "./PendingStore.js";
import { asksVersions, CREA_VERSION, findingLine, guideContext, keepFindings, VERSION_QUESTION_ID, versionQuestion } from "./PreReviewRules.js";
import { readTools } from "./ReadTools.js";

/**
 * The pre-review (plan §11.5 item 3; submissionAgent): a few minutes after the current draft changes, the agent reads
 * it with the archive's schema, its files, the accepted testing-guide items of its category (cited, never candidates)
 * and, through the read tools, similar posts; it lists what editors would ask for, so most first-round feedback is
 * handled before an editor looks. The list shows in the panel only. When the post claims a span of versions, the
 * authors are asked once, on the feedback list, which they tested (decision 39). Nothing is posted in the thread.
 */

const SETTLE_MS = 5 * 60_000;
const timers = new Map<string, NodeJS.Timeout>();

const ANSWER = z.object({
    findings: z.array(z.object({
        kind: z.enum(["missing", "contradiction", "duplicate", "style"]),
        text: z.string().describe("One short sentence an editor would say, e.g. \"say what happens when the output chest is full\"."),
        cite: z.string().nullable().describe("The guide item id it rests on, or for a duplicate the post code it resembles; else null."),
    })).describe("At most 8, most important first. Empty when the post is ready for review."),
});

const INSTRUCTIONS = `You pre-review one submission to a Minecraft technical archive before people review it.
List what an editor would ask the author for: information the archive expects and the post lacks (rates or speeds, version range, inputs and outputs, how to use it, a video or images), claims the files contradict (files lists each file's size and version), posts in this archive that look like duplicates or near-duplicates (use search_archive and get_post; cite the code), and departures from the archive's schema and style (schema).
Rely on the guide items (guide_items) where they apply, citing their ids; never invent requirements beyond them and common sense. Do not praise, do not restate the post, and leave out anything minor. Return no findings if the post is ready.`;

function key(submission: Submission): string {
    return `${submission.getGuildHolder().getGuildId()}:${submission.getId()}`;
}

export function schedulePreReview(submission: Submission): void {
    const at = key(submission);
    const previous = timers.get(at);
    if (previous) clearTimeout(previous);
    timers.set(at, setTimeout(() => {
        timers.delete(at);
        runPreReview(submission).catch(error => console.error("Pre-review failed:", error));
    }, SETTLE_MS));
}

async function filesText(submission: Submission): Promise<string> {
    const config = submission.getConfigManager();
    const lines = (config.getConfig(SubmissionConfigs.ATTACHMENTS) ?? []).map(file => {
        const facts = file.creaSessions?.length ? ` · ${sessionFileText(file)} (file metadata only)`
            : file.litematic ? ` · schematic ${file.litematic.size ?? "?"}, MC ${file.litematic.version ?? "?"}` : "";
        return `${file.name}${facts}${file.description ? ` · ${file.description}` : ""}`;
    });
    const images = (config.getConfig(SubmissionConfigs.IMAGES) ?? []).length;
    return [...lines, `${images} image${images === 1 ? "" : "s"}`].join("\n");
}

/** Reviews the current draft, unless it was already reviewed. Runs outside the work queue; writes inside it. */
export async function runPreReview(submission: Submission): Promise<void> {
    const holder = submission.getGuildHolder();
    if (!isFeatureOn(holder, "submissionAgent")) return;
    const config = submission.getConfigManager();
    const current = submission.getRevisionsManager().getCurrentRevision();
    if (!current || config.getConfig(SubmissionConfigs.AGENT)?.reviewedRevisionId === current.id) return;
    const revision: Revision | null = await submission.getRevisionsManager().getRevisionById(current.id);
    if (!revision) return;

    const channelId = config.getConfig(SubmissionConfigs.ARCHIVE_CHANNEL_ID);
    const channel = channelId ? (await holder.getRepositoryManager().getChannelReferences()).find(ref => ref.id === channelId) : undefined;
    const tags = (config.getConfig(SubmissionConfigs.TAGS) ?? []).map(tag => tag.name);
    const guides = isFeatureOn(holder, "testingGuides") && channel ? guideContext((await readGuides(holder).catch(() => null))?.items ?? [], channel.code, tags) : [];
    const range = entryVersionRange(revision.records);

    const answer = await runAgent({
        holder,
        chargeTo: submission.getId(),
        instructions: INSTRUCTIONS,
        material: {
            post: postToMarkdown(revision.records, revision.styles),
            channel: channel ? `${channel.code}: ${channel.name} (${channel.category}): ${channel.description}` : "not chosen yet",
            tags: tags.join(", ") || "none",
            files: await filesText(submission),
            versions: range ? `${JSON.stringify(range)}; Crea simulates Java ${CREA_VERSION} only` : "no version stated",
            guide_items: guides.map(item => item.line).join("\n") || "none",
            schema: schemaForModel(submission),
        },
        schema: ANSWER,
        estimate: 20_000,
        tools: readTools(holder, submission.getId()),
    });
    if (!answer) return;

    const index = await holder.getDictionaryManager().getArchiveIndex().catch(() => null);
    const codes = new Set(index ? [...index.codeToId.keys()].map(code => code.toUpperCase()) : []);
    const findings = keepFindings(answer.findings, new Set(guides.map(item => item.id)), codes);
    const botId = holder.getBot().client.user?.id;

    await onFreshSubmission(submission, async fresh => {
        if (!isFeatureOn(holder, "submissionAgent") || fresh.getRevisionsManager().getCurrentRevision()?.id !== revision.id) return;
        const freshConfig = fresh.getConfigManager();
        freshConfig.setConfig(SubmissionConfigs.AGENT, {
            tokens: 0,
            ...freshConfig.getConfig(SubmissionConfigs.AGENT),
            reviewedRevisionId: revision.id,
            review: findings.map(finding => {
                const id = finding.cite && index?.codeToId.get(finding.cite.toUpperCase());
                const thread = id && index?.idToData.get(id)?.thread;
                return findingLine(finding, thread ? `https://discord.com/channels/${holder.getGuildId()}/${thread}` : undefined);
            }),
            reviewAt: Date.now(),
        });
        const feedback = freshConfig.getConfig(SubmissionConfigs.FEEDBACK);
        if (range && asksVersions(range) && botId && !feedback.some(item => item.id === VERSION_QUESTION_ID)) {
            freshConfig.setConfig(SubmissionConfigs.FEEDBACK, [...feedback, versionQuestion(botId, fresh.getId(), range, Date.now())]);
        }
        await fresh.save();
        await fresh.statusUpdated().catch(error => console.error("Failed to redraw the panel after the pre-review:", error));
    });
    const similar = findings.flatMap(finding => finding.kind === "duplicate" && finding.cite
        ? [{ code: finding.cite.toUpperCase(), kind: "variant-of" as const, sentence: finding.text }] : []);
    if (similar.length) await suggestRelations(submission, revision, similar);
}

onRevisionPosted("agent-prereview", async (submission, _revision, meta) => {
    if (!isFeatureOn(submission.getGuildHolder(), "submissionAgent")) return;
    // A trivial fix changes no substance; the review of the revision it fixed still holds.
    if (meta.source === "trivial") return;
    schedulePreReview(submission);
});
