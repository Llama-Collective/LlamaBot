import type { ArchiveEntryData } from "../archive/ArchiveEntry.js";
import { RepositoryConfigs } from "../archive/RepositoryConfigs.js";
import { GuildConfigs } from "../config/GuildConfigs.js";
import type { GuildHolder } from "../GuildHolder.js";
import { withOpenThread } from "../guild/ThreadArchive.js";
import { MAX_CONTENT } from "../review/MessagePacking.js";
import type { Submission } from "../submissions/Submission.js";
import { SubmissionConfigs as C } from "../submissions/SubmissionConfigs.js";
import { SubmissionStatus } from "../submissions/SubmissionStatus.js";
import { editExactMessage } from "../ui/Outbound.js";
import { getCreaURL } from "../utils/attachments/AttachmentMessages.js";
import { buildGithubMediaContentURL, buildGithubRawContentURL, getGithubOwnerAndProject } from "../utils/GithubUrls.js";
import { managedFile, safeJoinPath } from "../utils/SafePath.js";
import { CREA_FOLDER, CREA_INDEX_FILE, CREA_SESSION_FILE } from "./CreaPublish.js";
import type { CreaRecordState } from "./CreaRecord.js";
import { coverageLine, currentCounts, outcomeLine, recordLink } from "./FindingOverview.js";
import { testingEnabled } from "./TestingCredits.js";

const heading = "## Testing\n**Crea · ";
type Section = { text: string; compact: string; reserve: number };

/** Conversation activity alone should never fetch or reopen an archive thread. */
export function testingDisplayChanged(before: CreaRecordState | null, after: CreaRecordState) {
    const inputs = (record: CreaRecordState | null) =>
        [record?.id, !!record?.people, !!record?.timelines, record?.counts, record?.files];
    return JSON.stringify(inputs(before)) !== JSON.stringify(inputs(after));
}

/** The record is a Discord link only. Only a completed GitHub export can supply a session download. */
export function testingSection(holder: GuildHolder, entry: ArchiveEntryData, entryPath: string, branch: string,
    record: CreaRecordState | null, exported: boolean): Section | undefined {
    const visible = record && record.people && /^[\w-]{22}$/.test(record.id) ? record : null;
    const counts = visible && currentCounts(visible, entry.attachments);
    const verdict = counts && outcomeLine(counts);
    if (!exported && !visible?.timelines && !verdict) return;
    const status = verdict || (visible?.files?.length && !counts ? "Files changed · retest needed" : "No current verdict");
    const coverage = counts && coverageLine(counts);
    const title = heading + status + "**" + (coverage ? " · " + coverage : "");
    const evidence = visible ? `[Testing record](<${recordLink(visible.id)}>)` : "";
    const download: string[] = [];
    const url = holder.getConfigManager().getConfig(GuildConfigs.GITHUB_REPO_URL);
    if (url) {
        const {owner, project} = getGithubOwnerAndProject(url);
        const extensions = holder.getRepositoryManager().getConfigManager().getConfig(RepositoryConfigs.LFS_EXTENSIONS);
        const build = extensions.includes("zip") ? buildGithubMediaContentURL : buildGithubRawContentURL;
        const path = [entryPath, CREA_FOLDER, CREA_SESSION_FILE].join("/").split("/").map(encodeURIComponent).join("/");
        const file = build(owner, project, branch, path);
        const view = getCreaURL(file, true);
        if (view) download.push(`[Open in Crea](<${view}>)`);
        download.push(`[Download session](<${file}>)`);
    }
    if (!evidence && !download.length) return;
    const render = (links: string[]) => [title, [evidence, ...links].filter(Boolean).join(" · ")].filter(Boolean).join("\n");
    // Reserve enough space for the background export without leaving a broken link while it runs.
    const full = render(download);
    const compact = render(exported ? download.slice(-1) : []);
    return { text: exported ? full : render([]), compact, reserve: full.length + 80 };
}

function generatedSuffix(suffix: string) {
    const [status, links, ...extra] = suffix.split("\n");
    if (extra.length || !/^[^\n]+\*\*(?: · [^\n]+)?$/.test(status) || !links) return false;
    return links.split(" · ").every(link => {
        const match = /^\[(Testing record|Open in Crea|Download session)\]\(<(https?:\/\/[^<> ]+)>\)$/.exec(link);
        if (!match) return false;
        if (match[1] === "Testing record") {
            const id = match[2].slice(-22);
            return /^[\w-]{22}$/.test(id) && match[2] === recordLink(id);
        }
        const address = match[1] === "Open in Crea" ? URL.parse(match[2])?.searchParams.get("url") : match[2];
        return !!address && /^https:\/\/(?:raw|media)\.githubusercontent\.com\/.+\/crea\/session\.crea\.zip$/.test(address)
            && (match[1] === "Download session" || match[2] === getCreaURL(address, true));
    });
}

/** A later export or verdict updates only our generated suffix, never the poster's own Testing heading. */
export function withTesting(content: string, section: Section): string | undefined {
    const start = content.lastIndexOf(heading);
    let prefix = content;
    if (start >= 0 && (start === 0 || content.slice(start - 2, start) === "\n\n")) {
        const suffix = content.slice(start + heading.length);
        if (generatedSuffix(suffix)) prefix = start ? content.slice(0, start - 2) : "";
    }
    const lead = prefix ? prefix + "\n\n" : "";
    for (const text of [section.text, section.compact]) if (lead.length + text.length <= MAX_CONTENT) return lead + text;
}

export async function publishedTesting(holder: GuildHolder, entry: ArchiveEntryData, folder: string, entryPath: string,
    branch: string, record: CreaRecordState | null) {
    if (!testingEnabled(holder)) return;
    const exists = async (name: string) => (await managedFile(safeJoinPath(folder, CREA_FOLDER, name)).catch(() => null))?.size;
    const exported = !!(await exists(CREA_INDEX_FILE) && await exists(CREA_SESSION_FILE));
    return testingSection(holder, entry, entryPath, branch, record, exported);
}

/** Serialized with republishing and retraction. Never append a new message after someone's discussion. */
export async function refreshPublishedTesting(submission: Submission) {
    const holder = submission.getGuildHolder();
    const config = submission.getConfigManager();
    if (!testingEnabled(holder) || config.getConfig(C.STATUS) !== SubmissionStatus.ACCEPTED || !config.getConfig(C.POST)) return;
    const repository = holder.getRepositoryManager();
    return repository.withRepoLock(async () => {
        if (repository.getLastPushError() || config.getConfig(C.STATUS) !== SubmissionStatus.ACCEPTED) return;
        const found = await repository.findEntryBySubmissionId(submission.getId());
        if (!found) return;
        const entry = found.entry.getData(), post = entry.post;
        if (!post || post.threadId !== config.getConfig(C.POST)?.threadId || entry.id !== submission.getId()) return;
        const section = await publishedTesting(holder, entry, found.entry.getFolderPath(), found.channelRef.path + "/" + found.entryRef.path,
            repository.getBranchName(), config.getConfig(C.CREA_RECORD));
        if (!section) return;
        const thread = await holder.getGuild().channels.fetch(post.threadId);
        if (!thread?.isThread() || thread.guildId !== holder.getGuildId() || thread.parentId !== post.forumId ||
            thread.ownerId !== thread.client.user.id || thread.locked) return;
        const id = post.continuingMessageIds.at(-1) || post.threadId;
        const message = await thread.messages.fetch({message: id, force: true, cache: false});
        if (message.id !== id || message.channelId !== thread.id || message.webhookId || message.author.id !== thread.client.user.id) return;
        const content = withTesting(message.content, section);
        if (!content) return;
        if (content !== message.content) await withOpenThread(thread, () =>
            editExactMessage(message, { content, allowedMentions: { parse: [] } }));
        return content.includes("[Download session](");
    });
}
