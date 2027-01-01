import { ButtonBuilder, ButtonStyle, escapeMarkdown } from "discord.js";
import type { Attachment } from "../submissions/Attachment.js";
import type { Submission } from "../submissions/Submission.js";
import { SubmissionConfigs as C } from "../submissions/SubmissionConfigs.js";
import { clip, count } from "../ui/Design.js";
import { getAuthorName } from "../utils/AuthorUtils.js";
import { submissionPreview, previewImage, isPreview } from "../crea/PreviewImage.js";
import { currentCounts, outcomeLine, recordLink } from "../crea/FindingOverview.js";
import { isFeatureOn } from "../features/Features.js";
import type { TurnSnapshot } from "./TurnState.js";
import { isStuck, reviewNeed, waited, type BoardRow } from "./ReviewBoard.js";

function text(value: string, max: number) {
    return clip(escapeMarkdown(value.replace(/\s+/g, " ").trim()), max);
}

function fileLine(files: Attachment[]): string | undefined {
    if (!files.length) return;
    const dimensions = files.map((file) => file.litematic?.size ?? file.schematic?.size).find((size) => size);
    const saves = files.filter((file) => file.creaSessions?.length).length;
    const worlds = files.filter((file) => file.wdl || file.wdls?.length).length;
    return (
        [dimensions && text(dimensions, 48), saves && count(saves, "Crea session"), worlds && count(worlds, "world")]
            .filter(Boolean)
            .join("  ·  ") || count(files.length, "file")
    );
}

const postUrl = /^https:\/\/discord\.com\/channels\/\d{15,20}\/\d{15,20}(?:\/\d{15,20})?$/;

export function reviewPreview(submission: Submission, snapshot: TurnSnapshot): BoardRow["preview"] {
    const cfg = submission.getConfigManager();
    const authors = (cfg.getConfig(C.AUTHORS) ?? []).filter((person) => !person.dontDisplay);
    const thread = `https://discord.com/channels/${submission.getGuildHolder().getGuildId()}/${submission.getId()}`;
    const message = (id?: string) => (id && /^\d{15,20}$/.test(id) ? `${thread}/${id}` : undefined);
    const draft = snapshot.currentRevision;
    const change = snapshot.reviewChange;
    const saved = cfg.getConfig(C.CREA_RECORD);
    const counts = saved?.counts && currentCounts(saved, cfg.getConfig(C.ATTACHMENTS));
    const outcomes = counts && outcomeLine(counts);
    // An unfinished link, mention or internal reference makes a poor excerpt.
    const summary = draft?.description?.split(/\r?\n/).find((line) => line.trim() && !/https?:|<[@#]|{{|^#|```/.test(line));
    return {
        image: submissionPreview(submission),
        designers: authors.map(getAuthorName).filter(Boolean),
        tags: (cfg.getConfig(C.TAGS) ?? []).map((tag) => tag.name),
        files: fileLine(cfg.getConfig(C.ATTACHMENTS) ?? []),
        description: summary && clip(summary, 150),
        draft: message(draft?.messageId),
        checklist: message(cfg.getConfig(C.STATUS_MESSAGE_ID)),
        ...(outcomes && saved && isFeatureOn(submission.getGuildHolder(), "testWithCrea") && submission.getGuildHolder().getBot().getCreaGrantKey() && {testing: {record: saved.id, outcomes}}),
        change: change && change.at >= (draft?.at ?? 0) ? { subject: change.subject, at: change.at, url: message(change.messageId) } : undefined,
    };
}

/** Reserve complete links and status lines before spending the remaining space on an excerpt. */
export function reviewCard(row: BoardRow, now: number) {
    const preview = row.preview ?? {};
    const title = text(row.name.replace(/[<>\[\]\\]/g, " "), 96).replace(/\\+$/, "") || "Untitled";
    const category = row.category && /^[\w-]{1,12}$/.test(row.category) ? row.category + "  ·  " : "";
    const heading = "### " + category + (postUrl.test(row.url) ? `[${title}](<${row.url}>)` : title);
    const age = waited(row.waitingSince, now);
    const progress = [
        "**" + (text(reviewNeed(row), 80) || "Needs review") + "**",
        age && (age === "just now" ? "Just added" : isStuck(row, now) ? `**Waiting ${age}**` : `Waiting ${age}`),
        row.assignment?.id && `Editor <@${row.assignment.id}>`,
        row.assignment?.seen === "changed" && "Needs another look",
    ].filter(Boolean).join("  ·  ");
    const testing = preview.testing && /^[\w-]{22}$/.test(preview.testing.record)
        ? "[Crea tests](<" + recordLink(preview.testing.record) + ">)  ·  " + text(preview.testing.outcomes, 90) : "";
    const change = preview.change;
    const label = change && text(change.subject, 24) + " updated";
    const recent = change && `${change.url && postUrl.test(change.url) ? `[${label}](<${change.url}>)` : label} <t:${Math.floor(change.at / 1000)}:R>`;
    const lines = [heading, progress, recent, testing].filter(Boolean);
    const details = [
        preview.designers?.length && "By " + text(preview.designers.join(", "), 72),
        preview.tags?.length && text(preview.tags.join("  ·  "), 72),
        preview.files && text(preview.files, 110),
    ].filter(Boolean).join("  ·  ");
    // Four reviews and up to 1,000 characters of board summary share one Discord message.
    const left = 725 - lines.join("\n").length;
    if (details && left >= 24) lines.push("-# " + clip(details, left - 4));
    const room = 725 - lines.join("\n").length;
    if (preview.description && room >= 30) lines.push(text(preview.description, Math.min(145, room - 1)));
    const photo = isPreview(preview.image) ? preview.image : previewImage(preview.image);
    const links: ButtonBuilder[] = [];
    const link = (label: string, url?: string) => {
        if (url && postUrl.test(url)) links.push(new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel(label).setURL(url));
    };
    link("Open draft", preview.draft);
    link("Checklist", preview.checklist);
    if (!links.length) link("Open thread", row.url);
    return {
        text: lines.join("\n"),
        thumbnail: photo ? { url: photo, description: `Preview of ${title}` } : undefined,
        links,
    };
}
