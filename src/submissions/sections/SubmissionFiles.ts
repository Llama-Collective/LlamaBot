import { ButtonBuilder, ButtonStyle, MessageFlags, escapeMarkdown, type ButtonInteraction } from "discord.js";
import { one } from "../../components/CustomIds.js";
import { sessionFileText } from "../../crea/SessionAttachment.js";
import type { GuildHolder } from "../../GuildHolder.js";
import type { Button } from "../../interface/Button.js";
import { withSubmission } from "../../interaction/SubmissionGuard.js";
import { button, buttons, canIllustrate, clip, count, page, sectionPages, type Page } from "../../ui/Design.js";
import { displayAttachmentLink } from "../../utils/attachments/AttachmentKinds.js";
import { formatSize } from "../../utils/StringUtils.js";
import type { Attachment } from "../Attachment.js";
import { SubmissionConfigs as C } from "../SubmissionConfigs.js";
import type { Submission } from "../Submission.js";

const filesId = one("p-files");
const PER_PAGE = 4;

function safeLink(value: string | undefined): string | undefined {
    if (!value || /[\s<>\u0000-\u001f]/.test(value)) return;
    try {
        const url = new URL(value);
        if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) return;
        return url.href.replaceAll("(", "%28").replaceAll(")", "%29");
    } catch {
        return;
    }
}

const nameOf = (file: Attachment) => escapeMarkdown(clip((file.name || "File").replace(/[\n\r[\]]/g, " "), 64));
export function fileInfo(file: Attachment, compact = true): string {
    const size = file.litematic?.size ?? file.schematic?.size;
    const version = file.litematic?.version ?? file.schematic?.version;
    // The chip already says Crea. Keep the app version in Open files.
    const session = sessionFileText(file, compact, !compact || !/\.crea\.zip$/i.test(file.name));
    return (
        session ||
        [
            size?.replace(/(\d)\s*[x×]\s*(?=\d)/gi, compact ? "$1×" : "$1 × "),
            version && `MC ${version}`,
            file.wdls?.length ? count(file.wdls.length, "world") : file.wdl?.version,
        ]
            .filter(Boolean)
            .join("  ·  ")
    );
}

/** Never truncate an upload URL to squeeze in another file. The full selection lives in Open files. */
export function fileSummary(files: Attachment[], budget: number, limit: number): string {
    if (!files.length) return "None";
    const lines: string[] = [];
    let omitted = files.length;
    for (const file of files.slice(0, limit)) {
        const direct = displayAttachmentLink(file.url, file.name);
        const url = direct ? undefined : safeLink(file.url);
        const label = nameOf(file);
        const info = clip(fileInfo(file), 130);
        const link = direct ?? (url && url.length <= 512 ? `[${label}](${url})` : label);
        const caption = !info
            ? link
            : files.length > 1 || file.creaSessions?.length
              ? `${link}\n\u2003${info}`
              : `${link}  ·  ${info}`;
        const part = caption.length <= budget ? caption : link;
        if (part.length > budget) break;
        if (!url || link !== label) omitted--;
        lines.push(part);
        budget -= part.length + 6;
    }
    if (omitted) lines.push(`${count(omitted, "more link")} in Open files`);
    return lines.join("\n\u2003");
}

export function submissionFilesButton() {
    return button(filesId.write("open"), "Open files");
}

/** Size each page around whole links. Only external sites use link buttons. */
export async function submissionFilesPage(submission: Submission, requested = 0): Promise<Page> {
    const cfg = submission.getConfigManager();
    const images = cfg.getConfig(C.IMAGES) ?? [],
        files = cfg.getConfig(C.ATTACHMENTS) ?? [];
    const selected = [...files, ...images];
    if (!selected.length) return { title: "No files selected", tone: "muted" };
    const sections = selected.map((file, i) => {
        const direct = displayAttachmentLink(file.url, file.name);
        const url = direct ? undefined : safeLink(file.url);
        const label = nameOf(file);
        const kind = i >= files.length ? "Image" : "Attachment";
        const info = [fileInfo(file, false) || kind, file.size && formatSize(file.size)].filter(Boolean).join("  ·  ");
        const action =
            !direct && url && url.length <= 512
                ? new ButtonBuilder()
                      .setStyle(ButtonStyle.Link)
                      .setURL(url)
                      .setLabel(file.canDownload && kind !== "Image" ? "Download" : "Open")
                : undefined;
        const detail = file.description ? escapeMarkdown(clip(file.description, 180)) : "";
        if (direct && direct.length <= 2600)
            return { text: [direct, clip(info, 300), detail].filter(Boolean).join("\n"), divide: true };
        const link = action ? "" : url && url.length <= 2400 ? url : "Link unavailable";
        return { label, text: [clip(info, 300), detail, link].filter(Boolean).join("\n"), divide: true, action };
    });
    const groups = sectionPages(sections, PER_PAGE, 3300);
    const pages = groups.length;
    const current = Math.max(0, Math.min(requested, pages - 1));
    const controls = [];
    if (current > 0) controls.push(button(filesId.write(String(current - 1)), "Previous"));
    if (current + 1 < pages) controls.push(button(filesId.write(String(current + 1)), "Next"));
    return {
        pose: "files",
        title: [files.length && count(files.length, "file"), images.length && count(images.length, "image")]
            .filter(Boolean)
            .join("  ·  "),
        sections: groups[current],
        footer: pages > 1 ? `Page ${current + 1} of ${pages}` : undefined,
        controls: controls.length ? [buttons(...controls)] : [],
    };
}

export class SubmissionFilesButton implements Button<string> {
    readonly customId = filesId;
    getID() {
        return filesId.id;
    }
    getBuilder() {
        return submissionFilesButton();
    }
    async execute(holder: GuildHolder, interaction: ButtonInteraction, value: string) {
        const submission = await withSubmission(holder, interaction, null);
        if (!submission) return;
        if (value === "open") await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        else await interaction.deferUpdate();
        const position = /^\d{1,4}$/.test(value) ? Number(value) : 0;
        await interaction.editReply(await page(await submissionFilesPage(submission, position), canIllustrate(interaction.appPermissions), interaction));
    }
}
