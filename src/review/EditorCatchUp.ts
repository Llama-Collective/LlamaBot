import { SnowflakeUtil } from "discord.js";
import { feedbackFor } from "../agent/FeedbackAccess.js";
import { isFeatureOn } from "../features/Features.js";
import type { Submission } from "../submissions/Submission.js";
import type { LastLooked } from "../submissions/SubmissionState.js";
import { SubmissionConfigs as C } from "../submissions/SubmissionConfigs.js";
import { recordLook } from "../submissions/sections/LastLooked.js";
import { clip, count } from "../ui/Design.js";
import { assignmentView } from "./AssignmentRules.js";
import { CHANGE_LINE_LIMIT, lastReviewChange, changeLine } from "./ReviewChange.js";

type Look = LastLooked[string];
const visits = new WeakMap<Submission, {user: string; through: number; previous: Look}>();

/** Capture what the reader could have seen before doing any network I/O.
 * A delayed response must not mark a newer draft read or undo a later visit. */
function snapshot(submission: Submission, user: string) {
    const cfg = submission.getConfigManager();
    const previous = cfg.getConfig(C.LAST_LOOKED)[user];
    const revision = submission.getRevisionsManager().getCurrentRevision()?.id ?? null;
    const unchanged = () => cfg.getConfig(C.LAST_LOOKED)[user] === previous &&
        (submission.getRevisionsManager().getCurrentRevision()?.id ?? null) === revision;
    return { previous, revision, unchanged };
}

/** More shows a short version. Since you looked can expand that visit once. */
export function detailVisit(submission: Submission, user: string, now = Date.now()) {
    const { previous, unchanged } = snapshot(submission, user);
    const visit = visits.get(submission);
    const expand = visit?.user === user && visit.through === previous?.at && now - visit.through <= 10 * 60_000;
    return {
        previous: expand ? visit.previous : previous,
        async delivered() {
            if (!unchanged()) return;
            if (visits.get(submission)?.user === user) visits.delete(submission);
            recordLook(submission, user, now);
            await submission.save();
        },
    };
}

export function newFindings(submission: Submission, since: number) {
    const holder = submission.getGuildHolder();
    if (!isFeatureOn(holder, "testWithCrea")) return;
    const messages = Object.values(submission.getConfigManager().getConfig(C.CREA_FINDING_NOTICES))
        .map(row => row.message).filter(message => /^\d{17,20}$/.test(message) && Number(SnowflakeUtil.timestampFrom(message)) > since)
        .sort((a, b) => a.length - b.length || a.localeCompare(b));
    if (!messages.length) return;
    const thread = "https://discord.com/channels/" + holder.getGuildId() + "/" + submission.getId();
    return "[" + count(messages.length, "new Crea finding") + "](<" + thread + "/" + messages.at(-1) + ">)";
}

/** Read under the existing submission queue. Delivery, not rendering the
 * tools, advances the cursor. Only the assigned editor gets this preview. */
export function editorCatchUp(submission: Submission, user: string, now = Date.now()) {
    const holder = submission.getGuildHolder(), cfg = submission.getConfigManager();
    if (!isFeatureOn(holder, "editorAssignments") || cfg.getConfig(C.ASSIGNED_EDITOR) !== user) return;
    const { previous, revision, unchanged } = snapshot(submission, user);
    const first = assignmentView(user, cfg.getConfig(C.EDITOR_HISTORY), cfg.getConfig(C.LAST_LOOKED), revision).seen === "new";
    const since = previous?.at ?? 0, lines: string[] = [];
    const thread = "https://discord.com/channels/" + holder.getGuildId() + "/" + submission.getId();
    const latest = lastReviewChange(submission);
    if (previous && latest && latest.at > since) {
        const link = latest.messageId && /^\d{17,20}$/.test(latest.messageId) ? " [View change](<" + thread + "/" + latest.messageId + ">)" : "";
        lines.push(clip(changeLine(latest), CHANGE_LINE_LIMIT) + link);
    }
    if (previous && previous.revisionId !== revision && (!lines.length || latest?.subject !== "Draft")) lines.push("The draft changed.");
    const feedback = feedbackFor(submission);
    const opened = feedback.filter(row => row.state === "open" && row.at > since).length;
    const resolved = previous && feedback.filter(row => row.state !== "open" && (row.resolvedAt ?? 0) > since).length;
    const files = isFeatureOn(holder, "fileCandidates")
        ? cfg.getConfig(C.CANDIDATES).filter(row => row.at > since && row.state === "open").length : 0;
    const activity = [opened && opened + (previous ? " new feedback" : " open feedback"), resolved && resolved + " addressed",
        files && count(files, "file") + " waiting"].filter(Boolean).join(" · ");
    if (activity) lines.push(activity);
    const findings = previous && newFindings(submission, since);
    if (findings) lines.push(findings);
    if (!first && !lines.length) return;
    const title = first ? "**Your first look as editor**" : "**Since you looked**  ·  <t:" + Math.floor(since / 1000) + ":R>";
    return {
        text: [title, ...lines].join("\n"),
        async delivered() {
            if (cfg.getConfig(C.ASSIGNED_EDITOR) !== user || !unchanged()) return;
            if (previous) visits.set(submission, {user, through: now, previous});
            recordLook(submission, user, now);
            await submission.save();
        },
    };
}
