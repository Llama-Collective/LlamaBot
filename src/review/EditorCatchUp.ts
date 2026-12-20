import { SnowflakeUtil } from "discord.js";
import { feedbackFor } from "../agent/FeedbackAccess.js";
import { isFeatureOn } from "../features/Features.js";
import type { Submission } from "../submissions/Submission.js";
import type { LastLooked } from "../submissions/SubmissionState.js";
import { SubmissionConfigs as C } from "../submissions/SubmissionConfigs.js";
import { recordLook } from "../submissions/sections/LastLooked.js";
import { clip, count } from "../ui/Design.js";
import { lastReviewChange, changeLine } from "./ReviewChange.js";

type Look = LastLooked[string];
const visits = new WeakMap<Submission, {user: string; through: number; previous: Look}>();

/** More shows a short version. The existing Since you looked button can expand
 * that same visit once, without consuming an edit that arrived after it. */
export function detailStart(submission: Submission, user: string, now = Date.now()): Look | undefined {
    const visit = visits.get(submission);
    const current = submission.getConfigManager().getConfig(C.LAST_LOOKED)[user];
    if (visit?.user === user && visit.through === current?.at && now - visit.through <= 10 * 60_000) return visit.previous;
    return current;
}

export function acknowledgeDetails(submission: Submission, user: string) {
    if (visits.get(submission)?.user === user) visits.delete(submission);
    recordLook(submission, user);
}

/** Read under the existing submission queue. Delivery, not rendering the
 * tools, advances the cursor. Only the assigned editor gets this preview. */
export function editorCatchUp(submission: Submission, user: string, now = Date.now()) {
    const holder = submission.getGuildHolder(), cfg = submission.getConfigManager();
    if (!isFeatureOn(holder, "editorAssignments") || cfg.getConfig(C.ASSIGNED_EDITOR) !== user) return;
    const previous = cfg.getConfig(C.LAST_LOOKED)[user];
    const revision = submission.getRevisionsManager().getCurrentRevision()?.id ?? null;
    const since = previous?.at ?? 0, lines: string[] = [];
    const thread = "https://discord.com/channels/" + holder.getGuildId() + "/" + submission.getId();
    const latest = lastReviewChange(submission);
    if (previous && latest && latest.at > since) {
        const link = latest.messageId && /^\d{17,20}$/.test(latest.messageId) ? " [View change](<" + thread + "/" + latest.messageId + ">)" : "";
        lines.push(clip(changeLine(latest), 210) + link);
    }
    if (previous && previous.revisionId !== revision && (!lines.length || latest?.subject !== "Draft")) lines.push("The draft changed.");
    const feedback = feedbackFor(submission);
    const opened = feedback.filter(row => row.state === "open" && row.at > since).length;
    const resolved = previous && feedback.filter(row => row.state !== "open" && (row.resolvedAt ?? 0) > since).length;
    const files = cfg.getConfig(C.CANDIDATES).filter(row => row.at > since && row.state === "open").length;
    const activity = [opened && opened + (previous ? " new feedback" : " open feedback"), resolved && resolved + " addressed",
        files && count(files, "file") + " waiting"].filter(Boolean).join(" · ");
    if (activity) lines.push(activity);
    if (previous && isFeatureOn(holder, "testWithCrea")) {
        const messages = Object.values(cfg.getConfig(C.CREA_FINDING_NOTICES))
            .map(row => row.message).filter(message => /^\d{17,20}$/.test(message) && Number(SnowflakeUtil.timestampFrom(message)) > since)
            .sort((a,b) => a.length - b.length || a.localeCompare(b));
        if (messages.length) lines.push("[" + count(messages.length, "new Crea finding") + "](<" + thread + "/" + messages.at(-1) + ">)");
    }
    if (previous && !lines.length) return;
    const title = previous ? "**Since you looked**  ·  <t:" + Math.floor(since / 1000) + ":R>" : "**Your first look**";
    return {
        text: [title, ...lines].join("\n"),
        async delivered() {
            if (cfg.getConfig(C.ASSIGNED_EDITOR) !== user || cfg.getConfig(C.LAST_LOOKED)[user] !== previous ||
                (submission.getRevisionsManager().getCurrentRevision()?.id ?? null) !== revision) return;
            if (previous) visits.set(submission, {user, through: now, previous});
            recordLook(submission, user, now);
            await submission.save();
        },
    };
}
