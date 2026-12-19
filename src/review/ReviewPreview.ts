import { EmbedBuilder, escapeMarkdown } from "discord.js";
import type { Attachment } from "../submissions/Attachment.js";
import type { Submission } from "../submissions/Submission.js";
import { SubmissionConfigs as C } from "../submissions/SubmissionConfigs.js";
import { clip, color, count } from "../ui/Design.js";
import { getAuthorName } from "../utils/AuthorUtils.js";
import { discordAttachmentLink } from "../utils/attachments/AttachmentKinds.js";
import { selectedImage, isPreview } from "../crea/PreviewImage.js";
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

/** Only render a selected, non-spoiler Discord image. Use the CDN path for Discord's image field.
 * No fetches, expiring query parameters, external tracking pixels or unreviewed candidate images. */
export function previewImage(url?: string): string | undefined {
    const safe = discordAttachmentLink(url);
    if (!safe) return;
    const parsed = new URL(safe);
    if (!/^\/attachments\/\d+\/\d+\/(?!SPOILER_)[^/]+$/i.test(parsed.pathname)) return;
    const clean = parsed.origin + parsed.pathname;
    return clean.length <= 2048 ? clean : undefined;
}

const postUrl = /^https:\/\/discord\.com\/channels\/\d{15,20}\/\d{15,20}(?:\/\d{15,20})?$/;

export function reviewPreview(submission: Submission, snapshot: TurnSnapshot): BoardRow["preview"] {
    const cfg = submission.getConfigManager();
    const images = cfg.getConfig(C.IMAGES) ?? [];
    const image = images
        .filter((file) => !/^SPOILER_/i.test(file.name))
        .map(
            (file) =>
                selectedImage(submission.getGuildHolder(), submission.getId(), file) ??
                previewImage(file.url) ??
                previewImage(file.processedUrl)
        )
        .find((url) => url);
    const authors = (cfg.getConfig(C.AUTHORS) ?? []).filter((person) => !person.dontDisplay);
    const thread = `https://discord.com/channels/${submission.getGuildHolder().getGuildId()}/${submission.getId()}`;
    const message = (id?: string) => (id && /^\d{15,20}$/.test(id) ? `${thread}/${id}` : undefined);
    const draft = snapshot.currentRevision;
    const change = snapshot.reviewChange;
    // An unfinished link, mention or internal reference makes a poor excerpt.
    const summary = draft?.description?.split(/\r?\n/).find((line) => line.trim() && !/https?:|<[@#]|{{|^#|```/.test(line));
    return {
        image,
        designers: authors.map(getAuthorName).filter(Boolean),
        tags: (cfg.getConfig(C.TAGS) ?? []).map((tag) => tag.name),
        files: fileLine(cfg.getConfig(C.ATTACHMENTS) ?? []),
        description: summary && clip(summary, 150),
        draft: message(draft?.messageId),
        checklist: message(cfg.getConfig(C.STATUS_MESSAGE_ID)),
        change: change && change.at >= (draft?.at ?? 0) ? { subject: change.subject, at: change.at, url: message(change.messageId) } : undefined,
    };
}

/** One small embed per review. The native title opens the thread and the two links skip to the actual work. */
export function reviewEmbed(row: BoardRow, now: number): EmbedBuilder {
    const preview = row.preview ?? {};
    const stuck = isStuck(row, now);
    const title = clip(row.name.replace(/\s+/g, " ").trim() || "Untitled", 100);
    const category = row.category && /^[\w-]{1,12}$/.test(row.category) ? row.category + "  ·  " : "";
    const embed = new EmbedBuilder()
        .setTitle(category + title)
        .setColor(stuck || row.turn === "editor" ? color.waiting : row.assignment?.id ? color.blue : color.teal);
    if (postUrl.test(row.url)) embed.setURL(row.url);
    const photo = isPreview(preview.image) ? preview.image : previewImage(preview.image);
    if (photo) embed.setThumbnail(photo);
    const designers = preview.designers?.length ? "By " + text(preview.designers.join(", "), 72) : "";
    const tags = preview.tags?.length ? text(preview.tags.join("  ·  "), 72) : "";
    const who = [designers, tags].filter(Boolean).join("  ·  ");
    const summary = preview.description && text(preview.description, 145);
    const age = waited(row.waitingSince, now)
        .replace(/ hours?$/, "h")
        .replace(/ days?$/, "d");
    const need = text(reviewNeed(row), 85);
    const progress = [
        need && "**" + need + "**",
        age && (stuck ? `**${age}**` : age),
        row.assignment?.seen === "changed" && "Needs another look",
    ]
        .filter(Boolean)
        .join("  ·  ");
    const editor = row.assignment?.id ? `Editor <@${row.assignment.id}>` : "";
    const links = [
        preview.draft && postUrl.test(preview.draft) && `[Draft](<${preview.draft}>)`,
        preview.checklist && postUrl.test(preview.checklist) && `[Checklist](<${preview.checklist}>)`,
    ]
        .filter(Boolean)
        .join("  ·  ");
    const details = [who, summary, preview.files && clip(preview.files, 110)].filter(Boolean).join("\n");
    const change = preview.change;
    const label = change && text(change.subject, 24) + " updated";
    const recent = change && `${change.url && postUrl.test(change.url) ? `[${label}](<${change.url}>)` : label} <t:${Math.floor(change.at / 1000)}:R>`;
    const actions = [progress, recent, [editor, links].filter(Boolean).join("  ·  ")].filter(Boolean).join("\n");
    return embed.setDescription([details, actions].filter(Boolean).join("\n\n") || "Needs review");
}
