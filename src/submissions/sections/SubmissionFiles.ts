import { ButtonBuilder, ButtonStyle, MessageFlags, escapeMarkdown, type ButtonInteraction } from "discord.js";
import { one } from "../../components/CustomIds.js";
import { sessionFileText } from "../../crea/SessionAttachment.js";
import type { GuildHolder } from "../../GuildHolder.js";
import type { Button } from "../../interface/Button.js";
import { withSubmission } from "../../interaction/SubmissionGuard.js";
import { button, buttons, clip, count, page, type Page } from "../../ui/Design.js";
import { refreshAttachments } from "../../utils/attachments/Download.js";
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
export function fileInfo(file: Attachment): string {
    return (
        sessionFileText(file, true) ||
        [
            file.litematic?.size ?? file.schematic?.size,
            file.litematic?.version ?? file.schematic?.version,
            file.wdls?.length ? count(file.wdls.length, "world") : file.wdl?.version,
        ]
            .filter(Boolean)
            .join("  ·  ")
    );
}

/** Keep masked links whole. Open files always lists the full selection, including long URLs. */
export function fileSummary(files: Attachment[], budget: number, limit: number): string {
    if (!files.length) return "None";
    const lines: string[] = [];
    for (const file of files.slice(0, limit)) {
        const url = safeLink(file.url);
        const label = nameOf(file);
        const info = clip(fileInfo(file), 130);
        const link = url && url.length <= 512 ? `[${label}](${url})` : label;
        const part = info ? `${link}  ·  ${info}` : link;
        if (part.length > budget) break;
        lines.push(part);
        budget -= part.length + 3;
    }
    if (files.length > lines.length) lines.push(`+${files.length - lines.length} in Open files`);
    return lines.join("\n     ");
}

export function submissionFilesButton() {
    return button(filesId.write("open"), "Open files");
}

/** Read-only and available to everyone in the submission thread. Refresh expiring CDN links on demand. */
export async function submissionFilesPage(submission: Submission, requested = 0): Promise<Page> {
    const cfg = submission.getConfigManager();
    const images = cfg.getConfig(C.IMAGES) ?? [],
        files = cfg.getConfig(C.ATTACHMENTS) ?? [];
    const selected = [...files, ...images];
    if (!selected.length) return { title: "No files selected", tone: "muted" };
    const pages = Math.ceil(selected.length / PER_PAGE);
    const current = Math.max(0, Math.min(requested, pages - 1));
    const start = current * PER_PAGE;
    const group = selected.slice(start, start + PER_PAGE);
    const urls = group.map((file) => safeLink(file.url) ?? "");
    const links = await refreshAttachments(urls, submission.getGuildHolder().getBot()).catch(() => urls);
    const controls = [];
    if (current > 0) controls.push(button(filesId.write(String(current - 1)), "Previous"));
    if (current + 1 < pages) controls.push(button(filesId.write(String(current + 1)), "Next"));
    return {
        title: [files.length && count(files.length, "file"), images.length && count(images.length, "image")]
            .filter(Boolean)
            .join("  ·  "),
        sections: group.map((file, i) => {
            const url = safeLink(links[i]);
            const label = nameOf(file);
            const kind = start + i >= files.length ? "Image" : "Attachment";
            const info = [fileInfo(file) || kind, file.size && formatSize(file.size)].filter(Boolean).join("  ·  ");
            const action =
                url && url.length <= 512
                    ? new ButtonBuilder()
                          .setStyle(ButtonStyle.Link)
                          .setURL(url)
                          .setLabel(file.canDownload && kind !== "Image" ? "Download" : "Open")
                    : undefined;
            // Keep long masked links separate from the metadata so Discord never receives a partial URL.
            const fallback = !action ? (url && url.length < 660 ? `[Open](${url})` : "Link unavailable") : "";
            const detail = file.description ? escapeMarkdown(clip(file.description, 180)) : "";
            return { label, text: [fallback, clip(info, 160), detail].filter(Boolean).join("\n"), divide: true, action };
        }),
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
        await interaction.editReply(await page(await submissionFilesPage(submission, position)));
    }
}
